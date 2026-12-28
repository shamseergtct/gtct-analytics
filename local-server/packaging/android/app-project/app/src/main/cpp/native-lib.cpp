// Starts the embedded Node.js (nodejs-mobile libnode) that runs the GTCT POS server.
// stdout / stderr of Node go to logcat under the tag "GTCT-POS-NODE".
#include <jni.h>
#include <string>
#include <vector>
#include <cstdlib>
#include <cstring>
#include <pthread.h>
#include <unistd.h>
#include <android/log.h>

#include "node.h"

static const char *TAG = "GTCT-POS-NODE";
static int pipe_stdout[2];
static int pipe_stderr[2];

static void *pump(void *arg) {
    const bool isErr = arg != nullptr;
    const int fd = isErr ? pipe_stderr[0] : pipe_stdout[0];
    char buf[2048];
    ssize_t n;
    while ((n = read(fd, buf, sizeof buf - 1)) > 0) {
        if (buf[n - 1] == '\n') --n;
        buf[n] = 0;
        __android_log_write(isErr ? ANDROID_LOG_ERROR : ANDROID_LOG_INFO, TAG, buf);
    }
    return nullptr;
}

static void redirect_output() {
    setvbuf(stdout, nullptr, _IONBF, 0);
    setvbuf(stderr, nullptr, _IONBF, 0);
    if (pipe(pipe_stdout) == 0) dup2(pipe_stdout[1], STDOUT_FILENO);
    if (pipe(pipe_stderr) == 0) dup2(pipe_stderr[1], STDERR_FILENO);
    pthread_t t1, t2;
    if (pthread_create(&t1, nullptr, pump, nullptr) == 0) pthread_detach(t1);
    if (pthread_create(&t2, nullptr, pump, (void *) 1) == 0) pthread_detach(t2);
}

extern "C" JNIEXPORT jint JNICALL
Java_com_gtct_pos_NodeService_startNodeWithArguments(JNIEnv *env, jclass, jobjectArray arguments) {
    const jsize count = env->GetArrayLength(arguments);
    std::vector<std::string> args;
    size_t total = 0;
    for (jsize i = 0; i < count; i++) {
        auto js = (jstring) env->GetObjectArrayElement(arguments, i);
        const char *c = env->GetStringUTFChars(js, nullptr);
        args.emplace_back(c);
        env->ReleaseStringUTFChars(js, c);
        env->DeleteLocalRef(js);
        total += args.back().size() + 1;
    }
    // libuv needs all arguments in one contiguous block of memory.
    char *buffer = (char *) calloc(total, 1);
    std::vector<char *> argv;
    char *pos = buffer;
    for (auto &a : args) {
        memcpy(pos, a.c_str(), a.size());
        argv.push_back(pos);
        pos += a.size() + 1;
    }
    redirect_output();
    return (jint) node::Start((int) argv.size(), argv.data());
}
