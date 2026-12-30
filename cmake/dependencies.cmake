include(FetchContent)

set(BUILD_TOOLS_TS_UTILS_GIT_REPOSITORY "https://github.com/alx-home/ts-utils.git" CACHE STRING "Git repository used to fetch ts-utils")
# Pinned to a commit: a moving branch would make builds non-reproducible.
set(BUILD_TOOLS_TS_UTILS_GIT_TAG "c636a1c1dd34b40644c4e46590a9141885f9619c" CACHE STRING "Git tag or commit used to fetch ts-utils")
