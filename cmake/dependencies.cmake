include(FetchContent)

set(BUILD_TOOLS_TS_UTILS_GIT_REPOSITORY "https://github.com/alx-home/ts-utils.git" CACHE STRING "Git repository used to fetch ts-utils")
# Pinned to a commit: a moving branch would make builds non-reproducible.
set(BUILD_TOOLS_TS_UTILS_GIT_TAG "14ba41999243d3308aede223c2f46a5a053042a3" CACHE STRING "Git tag or commit used to fetch ts-utils")
