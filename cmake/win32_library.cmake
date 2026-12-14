function(win32_library)
   set(options STATIC)
   set(oneValueArgs TARGET_NAME COMPILE_OPTIONS CXX_STANDARD)
   set(multiValueArgs FILES)
   cmake_parse_arguments(PARSE_ARGV 0 arg
      "${options}" "${oneValueArgs}" "${multiValueArgs}"
   )

   if(NOT arg_CXX_STANDARD)
      set(arg_CXX_STANDARD 23)
   endif()

   list(LENGTH arg_FILES size_FILES)

   if(size_FILES GREATER 0)
      set(SCOPE PUBLIC)
      if(arg_STATIC)
         add_library(${arg_TARGET_NAME} STATIC ${arg_FILES})
      else()
         add_library(${arg_TARGET_NAME} ${arg_FILES})
      endif()
   else()
      set(SCOPE INTERFACE)
      add_library(${arg_TARGET_NAME} INTERFACE)
   endif()

   target_include_directories(${arg_TARGET_NAME} ${SCOPE} ${CMAKE_CURRENT_SOURCE_DIR})

   set_target_properties(${arg_TARGET_NAME}
      PROPERTIES
         LINKER_LANGUAGE CXX
         CXX_STANDARD ${arg_CXX_STANDARD}
         # Correct property spelling: `CMAKE_CXX_STANDARD_REQUIRED` and `CMAKE_CXX_EXTENSIONS` are
         # variables, so setting them as properties was a no-op.
         #
         # `CXX_STANDARD_REQUIRED` is deliberately left off: callers pass a standard above what
         # CMake knows how to request (`CXX_STANDARD 26`) to mean "the newest this compiler has",
         # and requiring it turns that into a hard configure error.
         CXX_EXTENSIONS OFF
   )

   # `CXX_STANDARD` is a build property: it does nothing on an INTERFACE library, and it never
   # propagates, so a consumer that does not select a standard itself (a plain `add_library` that
   # links one of these) used to fall back to the compiler default. The explicit flag this function
   # added was the only thing that reached those consumers, which is why removing it broke them.
   #
   # A compile feature does both - it propagates through INTERFACE targets and CMake emits exactly
   # one flag for the whole dependency graph - so it is used wherever the requested standard is one
   # CMake understands. Above that (the `26` callers) the raw flag below is still the only thing
   # that can express "newest available".
   if(arg_CXX_STANDARD LESS_EQUAL 23)
      target_compile_features(${arg_TARGET_NAME} ${SCOPE} cxx_std_${arg_CXX_STANDARD})
      set(BUILD_TOOLS_STANDARD_AS_FEATURE ON)
   else()
      set(BUILD_TOOLS_STANDARD_AS_FEATURE OFF)
   endif()

   target_compile_definitions(${arg_TARGET_NAME} PRIVATE NOMINMAX)

   if(ENABLE_ASAN)
      if(CMAKE_CXX_COMPILER_ID STREQUAL "Clang")
         if(MSVC)
            # ASAN with clang-cl requires the release CRT (/MD), not the debug CRT (/MDd).
            set_property(TARGET ${arg_TARGET_NAME} PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
         endif()

         target_compile_definitions(${arg_TARGET_NAME} ${SCOPE}
            _ITERATOR_DEBUG_LEVEL=0
            _HAS_ITERATOR_DEBUGGING=0
            _DISABLE_STRING_ANNOTATION
            _DISABLE_VECTOR_ANNOTATION
         )

         if(ASAN_RT_DIR)
            target_link_options(${arg_TARGET_NAME} PRIVATE "/LIBPATH:${ASAN_RT_DIR}")
         endif()

         target_link_libraries(${arg_TARGET_NAME} PRIVATE
            clang_rt.asan_dynamic-x86_64
            clang_rt.asan_dynamic_runtime_thunk-x86_64
         )

         if(ASAN_RT_DIR)
            add_custom_command(TARGET ${arg_TARGET_NAME} POST_BUILD
               COMMAND ${CMAKE_COMMAND} -E copy_if_different
               "${ASAN_RT_DIR}/clang_rt.asan_dynamic-x86_64.dll"
               "$<TARGET_FILE_DIR:${arg_TARGET_NAME}>/clang_rt.asan_dynamic-x86_64.dll"
            )
         endif()
      else()
         target_link_options(${arg_TARGET_NAME} PRIVATE /fsanitize=address /fsanitize-address-use-after-scope /fsanitize=undefined)
      endif()
   endif()

   set(COMPILE_OPTIONS ${arg_COMPILE_OPTIONS})

   if(MSVC)
      if(CMAKE_CXX_COMPILER_ID STREQUAL "Clang")
         # Only when the standard is not already a compile feature: a feature is emitted once for the
         # whole graph, a raw flag appended next to it is a duplicate.
         if(NOT BUILD_TOOLS_STANDARD_AS_FEATURE)
            list(APPEND COMPILE_OPTIONS -std=c++${arg_CXX_STANDARD})
         endif()

         list(APPEND COMPILE_OPTIONS
            "$<$<CONFIG:DEBUG>:-DDEBUG>"
            -Wall -Wextra -Wpedantic -Wcast-align -Waddress-of-packed-member -Werror
            -ftemplate-backtrace-limit=0
            "$<$<CONFIG:Release>:-O3>"
            "$<$<CONFIG:Debug>:-O0>"
         )

         if(ENABLE_ASAN)
            list(APPEND COMPILE_OPTIONS "-fsanitize=address")
         endif()

         list(FILTER COMPILE_OPTIONS EXCLUDE REGEX "^$")
         list(TRANSFORM COMPILE_OPTIONS PREPEND "-clang:")

         if(CMAKE_BUILD_TYPE STREQUAL "Debug")
            set(COMPILE_OPTIONS /Zi /Zc:__cplusplus /EHsc /Od ${COMPILE_OPTIONS})

            if(NOT DEFINED SANITIZE)
               set(COMPILE_OPTIONS /MDd ${COMPILE_OPTIONS})
            endif()
         endif()

         if(DEFINED SANITIZE AND SANITIZE STREQUAL "address")
            target_compile_options(${arg_TARGET_NAME} ${SCOPE} /W4 /bigobj /MD ${COMPILE_OPTIONS})
         else()
            target_compile_options(${arg_TARGET_NAME} ${SCOPE} /W4 /bigobj ${COMPILE_OPTIONS})
         endif()
      else()
         # No `/std:` here: `CXX_STANDARD` above already makes CMake emit the standard flag, and a
         # second one produces "cl : Command line warning D9025 : overriding '/std:c++latest' with
         # '/std:c++23'". A dependency asking for `cxx_std_23` makes CMake choose
         # `-std:c++latest` on MSVC, which already covers C++23.
         list(APPEND COMPILE_OPTIONS
            "$<$<CONFIG:DEBUG>:/DDEBUG>"
            "$<$<CONFIG:Release>:/O2>"
            "$<$<CONFIG:Debug>:/Od>"
            /Zc:__cplusplus
            /EHsc
            /permissive-
            /utf-8
            /wd4189
            /WX
         )

         if(ENABLE_ASAN)
            list(APPEND COMPILE_OPTIONS /fsanitize=address /fsanitize-address-use-after-scope)
         endif()

         if(CMAKE_BUILD_TYPE STREQUAL "Debug")
            list(APPEND COMPILE_OPTIONS /Zi)

            if(NOT DEFINED SANITIZE)
               list(APPEND COMPILE_OPTIONS /MDd)
            endif()
         endif()

         list(FILTER COMPILE_OPTIONS EXCLUDE REGEX "^$")

         if(DEFINED SANITIZE AND SANITIZE STREQUAL "address")
            target_compile_options(${arg_TARGET_NAME} ${SCOPE} /W4 /bigobj /MD ${COMPILE_OPTIONS})
         else()
            target_compile_options(${arg_TARGET_NAME} ${SCOPE} /W4 /bigobj ${COMPILE_OPTIONS})
         endif()
      endif()
   else()
      # Same reasoning as the clang branch: the feature already carries the standard when CMake
      # knows the requested one.
      if(NOT BUILD_TOOLS_STANDARD_AS_FEATURE)
         list(APPEND COMPILE_OPTIONS -std=c++${arg_CXX_STANDARD})
      endif()

      list(APPEND COMPILE_OPTIONS
         "$<$<CONFIG:DEBUG>:-DDEBUG>"
         -Wall -Wextra -Wpedantic -Wcast-align -Waddress-of-packed-member -Werror
         -ftemplate-backtrace-limit=0
         "$<$<CONFIG:Release>:-O3>"
         "$<$<CONFIG:Debug>:-O0>"
      )

      if(CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
         list(APPEND COMPILE_OPTIONS -Wno-changes-meaning)
      endif()

      if(ENABLE_ASAN)
         list(APPEND COMPILE_OPTIONS "-fsanitize=address")
      endif()

      target_compile_options(${arg_TARGET_NAME} ${SCOPE}
         ${COMPILE_OPTIONS}
         -ggdb3 -pg -g
         -D_GNU_SOURCE
         -Wno-psabi
      )
   endif()
endfunction(win32_library)