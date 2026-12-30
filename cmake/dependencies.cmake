include(FetchContent)

set(BUILD_TOOLS_TS_UTILS_GIT_REPOSITORY "https://github.com/alx-home/ts-utils.git" CACHE STRING "Git repository used to fetch ts-utils")
# Pinned to a commit: a moving branch would make builds non-reproducible.
set(BUILD_TOOLS_TS_UTILS_GIT_TAG "773356f828becaeb5cf861a0e3a1aaae8478247d" CACHE STRING "Git tag or commit used to fetch ts-utils")
