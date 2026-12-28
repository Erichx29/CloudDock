cmake_minimum_required(VERSION 3.16)
project(webdav_tray LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(entry SHARED napi_init.cpp)

target_include_directories(entry PRIVATE
    ${OHOS_SDK_NATIVE}/sysroot/usr/include
    ${OHOS_SDK_NATIVE}/sysroot/usr/include/napi
)

target_link_libraries(entry PUBLIC
    ace_napi.z
    hilog_ndk.z
)
