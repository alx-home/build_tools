include(FetchContent)

set(BUILD_TOOLS_TS_UTILS_GIT_REPOSITORY "https://github.com/alx-home/ts-utils.git" CACHE STRING "Git repository used to fetch ts-utils")
# Pinned to a commit: a moving branch would make builds non-reproducible.
set(BUILD_TOOLS_TS_UTILS_GIT_TAG "eab2f43a8b0409d8443c592abd3b4d94cc6b4edd" CACHE STRING "Git tag or commit used to fetch ts-utils")
