#ifndef HS_OJ_FILTER_H
#define HS_OJ_FILTER_H
#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

/* Minimal declarations for libseccomp's stable C ABI. */
typedef void *scmp_filter_ctx;
extern scmp_filter_ctx seccomp_init(uint32_t);
extern int seccomp_rule_add(scmp_filter_ctx, uint32_t, int, unsigned int, ...);
extern int seccomp_load(scmp_filter_ctx);
extern void seccomp_release(scmp_filter_ctx);
extern int seccomp_syscall_resolve_name(const char *);

#define SCMP_ACT_ALLOW 0x7fff0000U
#define SCMP_ACT_ERRNO(x) (0x00050000U | ((x) & 0x0000ffffU))

static void install_filter(int compile_mode) {
  scmp_filter_ctx ctx = seccomp_init(SCMP_ACT_ERRNO(EPERM));
  if (!ctx)
    childfail("seccomp init");
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0)
    childfail("no_new_privs");

  static const char *const common[] = {"read",
                                       "write",
                                       "readv",
                                       "writev",
                                       "pread64",
                                       "pwrite64",
                                       "close",
                                       "lseek",
                                       "mmap",
                                       "mprotect",
                                       "munmap",
                                       "mremap",
                                       "brk",
                                       "madvise",
                                       "mincore",
                                       "rt_sigaction",
                                       "rt_sigprocmask",
                                       "rt_sigreturn",
                                       "sigaltstack",
                                       "ioctl",
                                       "fstat",
                                       "newfstatat",
                                       "stat",
                                       "lstat",
                                       "access",
                                       "faccessat",
                                       "open",
                                       "openat",
                                       "readlink",
                                       "readlinkat",
                                       "getcwd",
                                       "getdents64",
                                       "arch_prctl",
                                       "set_tid_address",
                                       "set_robust_list",
                                       "rseq",
                                       "clock_gettime",
                                       "clock_getres",
                                       "gettimeofday",
                                       "nanosleep",
                                       "clock_nanosleep",
                                       "getpid",
                                       "getppid",
                                       "gettid",
                                       "uname",
                                       "sysinfo",
                                       "sched_yield",
                                       "execve",
                                       "exit",
                                       "exit_group",
                                       "futex",
                                       "prlimit64",
                                       "getrlimit",
                                       "getrusage",
                                       "dup",
                                       "dup2",
                                       "dup3",
                                       "pipe",
                                       "pipe2",
                                       "poll",
                                       "ppoll",
                                       "select",
                                       "pselect6",
                                       "statx",
                                       "fcntl",
                                       "fsync",
                                       "fdatasync",
                                       "umask",
                                       "getuid",
                                       "geteuid",
                                       "getgid",
                                       "getegid",
                                       "getrandom",
                                       "restart_syscall"};
  static const char *const compiler_extra[] = {
      "clone",     "clone3",   "wait4",          "waitid",   "execveat",
      "vfork",     "unlink",   "unlinkat",       "rename",   "renameat",
      "renameat2", "mkdir",    "mkdirat",        "rmdir",    "link",
      "linkat",    "symlink",  "symlinkat",      "chmod",    "fchmod",
      "fchmodat",  "chown",    "fchown",         "fchownat", "truncate",
      "ftruncate", "sendfile", "copy_file_range"};
  size_t n = sizeof(common) / sizeof(common[0]);
  for (size_t i = 0; i < n; ++i) {
    const char *name = common[i];
    int number = seccomp_syscall_resolve_name(name);
    if (number >= 0 && seccomp_rule_add(ctx, SCMP_ACT_ALLOW, number, 0) < 0)
      childfail("seccomp rule");
  }
  if (compile_mode) {
    for (size_t i = 0; i < sizeof(compiler_extra) / sizeof(compiler_extra[0]);
         ++i) {
      int number = seccomp_syscall_resolve_name(compiler_extra[i]);
      if (number >= 0 && seccomp_rule_add(ctx, SCMP_ACT_ALLOW, number, 0) < 0)
        childfail("seccomp compiler rule");
    }
  }
  if (seccomp_load(ctx) < 0)
    childfail("seccomp load");
  seccomp_release(ctx);
}
#endif
