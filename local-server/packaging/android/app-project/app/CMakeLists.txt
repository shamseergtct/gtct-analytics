cmake_minimum_required(VERSION 3.22.1)
project(gtctpos)

add_library(gtct-node-bridge SHARED src/main/cpp/native-lib.cpp)

# libnode = nodejs-mobile (Node 18 LTS for Android). Fetched by scripts/prepare.sh into app/libnode/.
include_directories(${CMAKE_SOURCE_DIR}/libnode/include/node)
add_library(libnode SHARED IMPORTED)
set_target_properties(libnode PROPERTIES IMPORTED_LOCATION ${CMAKE_SOURCE_DIR}/libnode/bin/${ANDROID_ABI}/libnode.so)

find_library(log-lib log)
target_link_libraries(gtct-node-bridge libnode ${log-lib})
