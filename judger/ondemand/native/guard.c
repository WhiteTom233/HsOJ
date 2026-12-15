#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/capability.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <sys/socket.h>
#include <unistd.h>

static int setupfd = -1;
static volatile long long *pre_cpu_us;
static void die(const char *s) {
  int e = errno;
  if (setupfd >= 0)
    (void)write(setupfd, &e, sizeof e);
  dprintf(2, "guard: %s: %s\n", s, strerror(e));
  exit(125);
}
static void path(char *b, size_t n, const char *root, const char *p) {
  if (snprintf(b, n, "%s%s", root, p) >= (int)n) {
    errno = ENAMETOOLONG;
    die("path");
  }
}
static void dir(const char *p) {
  if (mkdir(p, 0755) < 0 && errno != EEXIST)
    die("mkdir");
}
static void bindro(const char *src, const char *dst) {
  if (mount(src, dst, NULL, MS_BIND | MS_REC, NULL) < 0)
    die("bind");
  if (mount(NULL, dst, NULL,
            MS_BIND | MS_REMOUNT | MS_RDONLY | MS_NOSUID | MS_NODEV, NULL) < 0)
    die("remount ro");
}
static void lim(int r, rlim_t v) {
  struct rlimit x = {v, v};
  if (setrlimit(r, &x) < 0)
    die("rlimit");
}
static void no_caps(void) {
  for (int i = 0; i <= CAP_LAST_CAP; i++)
    if (prctl(PR_CAPBSET_DROP, i, 0, 0, 0) < 0 && errno != EINVAL)
      die("cap drop");
  struct __user_cap_header_struct h = {_LINUX_CAPABILITY_VERSION_3, 0};
  struct __user_cap_data_struct d[2] = {{0}};
  if (syscall(SYS_capset, &h, d) < 0)
    die("capset");
}

static void childfail(const char *s) {
  int e = errno;
  if (setupfd >= 0)
    (void)write(setupfd, &e, sizeof e);
  dprintf(2, "guard: %s: %s\n", s, strerror(e));
  _exit(125);
}
#include "filter.h"
static int valid_file_name(const char *name) {
  size_t len = strlen(name);
  return len > 0 && len <= 128 &&
         strspn(name,
                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-") ==
             len &&
         strspn(name,
                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_") >
             0 &&
         strstr(name, "..") == NULL;
}
static int send_output_fd(int socket_fd, int output_fd) {
  char byte = 1;
  struct iovec iov = {.iov_base = &byte, .iov_len = 1};
  union {
    struct cmsghdr align;
    char bytes[CMSG_SPACE(sizeof(int))];
  } control = {0};
  struct msghdr msg = {0};
  msg.msg_iov = &iov;
  msg.msg_iovlen = 1;
  msg.msg_control = control.bytes;
  msg.msg_controllen = sizeof(control.bytes);
  struct cmsghdr *cmsg = CMSG_FIRSTHDR(&msg);
  cmsg->cmsg_level = SOL_SOCKET;
  cmsg->cmsg_type = SCM_RIGHTS;
  cmsg->cmsg_len = CMSG_LEN(sizeof(int));
  memcpy(CMSG_DATA(cmsg), &output_fd, sizeof(output_fd));
  return sendmsg(socket_fd, &msg, 0) == 1 ? 0 : -1;
}
static void setup(const char *root, const char *work, const char *mode, int ms,
                  int mb, const char *out, char **cmd, const char *input,
                  const char *input_name) {
  if (mount(NULL, "/", NULL, MS_REC | MS_PRIVATE, NULL) < 0)
    childfail("private mounts");
  if (mount("tmpfs", root, "tmpfs", MS_NOSUID | MS_NODEV, "size=2m,mode=0755") <
      0)
    childfail("tmpfs");
  char b[4096];
  const char *dirs[] = {"/lib", "/lib64", "/usr", "/bin"};
  for (int i = 0; i < 4; i++) {
    if ((i == 2 || i == 3) && strcmp(mode, "compile"))
      continue;
    path(b, sizeof b, root, dirs[i]);
    dir(b);
    bindro(dirs[i], b);
  }
  const char *sub[] = {"/work", "/build", "/tmp"};
  for (int i = 0; i < 3; i++) {
    path(b, sizeof b, root, sub[i]);
    dir(b);
  }
  if (!strcmp(mode, "compile")) {
    path(b, sizeof b, root, "/work");
    if (mount(work, b, NULL, MS_BIND, NULL) < 0)
      childfail("work bind");
  } else {
    char src[4096];
    struct stat st;
    if (snprintf(src, sizeof src, "%s/main", work) >= (int)sizeof src)
      childfail("binary path");
    if (lstat(src, &st) < 0 || !S_ISREG(st.st_mode) || st.st_nlink != 1)
      childfail("binary must be regular and private");
    path(b, sizeof b, root, "/build/main");
    int target = open(b, O_CREAT | O_WRONLY, 0755);
    if (target < 0)
      childfail("binary target");
    close(target);
    if (mount(src, b, NULL, MS_BIND, NULL) < 0)
      childfail("binary bind");
    if (mount(NULL, b, NULL,
              MS_BIND | MS_REMOUNT | MS_RDONLY | MS_NOSUID | MS_NODEV,
              NULL) < 0)
      childfail("binary ro");
  }
  if (!strcmp(mode, "files")) {
    char workdir[4096], dst[4096], opts[128];
    struct stat st;
    path(workdir, sizeof workdir, root, "/work");
    if (lstat(input, &st) < 0 || !S_ISREG(st.st_mode))
      childfail("input file");
    if (snprintf(opts, sizeof opts, "size=%lld,mode=0700,nr_inodes=4",
                 atoll(out) + 4096) >= (int)sizeof opts ||
        mount("tmpfs", workdir, "tmpfs", MS_NOSUID | MS_NODEV | MS_NOEXEC,
              opts) < 0)
      childfail("work tmpfs");
    if (snprintf(dst, sizeof dst, "%s/%s", workdir, input_name) >=
        (int)sizeof dst)
      childfail("input target");
    int fd = open(dst, O_CREAT | O_WRONLY | O_CLOEXEC, 0600);
    if (fd < 0) childfail("input target");
    close(fd);
    if (mount(input, dst, NULL, MS_BIND, NULL) < 0 ||
        mount(NULL, dst, NULL,
              MS_BIND | MS_REMOUNT | MS_RDONLY | MS_NOSUID | MS_NODEV |
                  MS_NOEXEC,
              NULL) < 0)
      childfail("input bind");
  }
  path(b, sizeof b, root, "/tmp");
  if (mount("tmpfs", b, "tmpfs", MS_NOSUID | MS_NODEV, "size=16m,mode=1777") <
      0)
    childfail("private tmp");
  if (chroot(root) < 0 ||
      chdir(!strcmp(mode, "compile") || !strcmp(mode, "files") ? "/work" : "/build") < 0)
    childfail("chroot");
  lim(RLIMIT_AS, (rlim_t)mb * 1024 * 1024);
  lim(RLIMIT_STACK, 8 * 1024 * 1024);
  lim(RLIMIT_CORE, 0);
  lim(RLIMIT_NOFILE, 64);
  lim(RLIMIT_FSIZE,
      !strcmp(mode, "compile") ? 128UL * 1024 * 1024 : (rlim_t)atoll(out) + (!strcmp(mode, "files") ? 1 : 0));
  struct rlimit cpu = {(rlim_t)((ms + 999) / 1000),
                       (rlim_t)((ms + 999) / 1000 + 1)};
  if (setrlimit(RLIMIT_CPU, &cpu) < 0)
    childfail("cpu limit");
  if (prctl(PR_SET_SECUREBITS, 0x0f) < 0)
    childfail("securebits");
  no_caps();
  install_filter(!strcmp(mode, "compile"));
  close(3);
  for (int fd = 4; fd < 1024; fd++)
    if (fd != setupfd)
      close(fd);
  char *env[] = {"PATH=/usr/bin:/bin", "HOME=/tmp", "LANG=C.UTF-8", NULL};
  struct rusage before;
  if (getrusage(RUSAGE_SELF, &before) < 0)
    childfail("pre-exec usage");
  *pre_cpu_us =
      (long long)before.ru_utime.tv_sec * 1000000 + before.ru_utime.tv_usec +
      (long long)before.ru_stime.tv_sec * 1000000 + before.ru_stime.tv_usec;
  execve(!strcmp(mode, "compile") ? "/usr/bin/g++" : cmd[0], cmd, env);
  childfail("exec");
}
int main(int argc, char **argv) {
  if (argc < 8) {
    errno = EINVAL;
    die("arguments");
  }
  const char *root = argv[1], *work = argv[2], *mode = argv[3];
  int files = !strcmp(mode, "files");
  if (strcmp(mode, "compile") && strcmp(mode, "run") && !files) {
    errno = EINVAL;
    die("invalid mode");
  }
  if ((!strcmp(mode, "compile") && strcmp(argv[7], "g++") &&
       strcmp(argv[7], "/usr/bin/g++")) ||
      ((!strcmp(mode, "run") || files) && strcmp(argv[7], "/build/main"))) {
    errno = EINVAL;
    die("invalid command");
  }
  if (files && argc != 11) {
    errno = EINVAL;
    die("file arguments");
  }
  int ms = atoi(argv[4]), mb = atoi(argv[5]);
  if (root[0] != '/' || !strcmp(root, "/") || work[0] != '/' || ms < 1 ||
      mb < 16) {
    errno = EINVAL;
    die("invalid arguments");
  }
  if (files) {
    if (!valid_file_name(argv[9]) || !valid_file_name(argv[10])) {
      errno = EINVAL;
      die("file name");
    }
    if (!strcmp(argv[9], argv[10]) || argv[8][0] != '/') {
      errno = EINVAL;
      die("file arguments");
    }
  }
  if (getpid() != 1) {
    errno = EPERM;
    die("pid namespace");
  }
  pre_cpu_us = mmap(NULL, sizeof(*pre_cpu_us), PROT_READ | PROT_WRITE,
                    MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  if (pre_cpu_us == MAP_FAILED)
    die("usage page");
  int p[2];
  if (pipe2(p, O_CLOEXEC) < 0)
    die("pipe");
  pid_t pid = fork();
  if (pid < 0)
    die("fork");
  if (pid == 0) {
    close(p[0]);
    if (files)
      close(4);
    setupfd = p[1];
    char *cmd[] = {argv[7], NULL};
    /* fd 4 is inherited from the launcher and only the parent sends output. */
    setup(root, work, mode, ms, mb, argv[6], files ? cmd : argv + 7,
          files ? argv[8] : NULL, files ? argv[9] : NULL);
    _exit(125);
  }
  close(p[1]);
  int se = 0;
  ssize_t nr;
  do {
    nr = read(p[0], &se, sizeof se);
  } while (nr < 0 && errno == EINTR);
  close(p[0]);
  if (nr < 0) {
    die("setup pipe read");
  }
  if (nr > 0) {
    waitpid(pid, NULL, 0);
    errno = se;
    die("child setup");
  }
  struct rusage ru;
  int st;
  while (wait4(pid, &st, 0, &ru) < 0) {
    if (errno == EINTR)
      continue;
    die("wait4");
  }
  int ec = WIFEXITED(st) ? WEXITSTATUS(st) : 0,
      sig = WIFSIGNALED(st) ? WTERMSIG(st) : 0;
  long long total =
      (long long)ru.ru_utime.tv_sec * 1000000 + ru.ru_utime.tv_usec +
      (long long)ru.ru_stime.tv_sec * 1000000 + ru.ru_stime.tv_usec;
  long long cpu = total - *pre_cpu_us;
  if (cpu < 0)
    cpu = 0;
  int limit = (ms + 999) / 1000;
  int timeout =
      sig == SIGXCPU || (sig == SIGKILL && cpu >= (long long)limit * 1000000);
  int output = sig == SIGXFSZ;
  int has_output = 0;
  if (files && !output && WIFEXITED(st) && ec == 0) {
    char output_path[4096];
    struct stat ost;
    if (snprintf(output_path, sizeof output_path, "%s/work/%s", root,
                 argv[10]) >= (int)sizeof output_path) {
      errno = ENAMETOOLONG;
      die("output path");
    }
    int fd = open(output_path, O_NOFOLLOW | O_RDONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd >= 0) {
      if (fstat(fd, &ost) < 0) {
        die("output stat");
      } else if (!S_ISREG(ost.st_mode) || ost.st_nlink != 1 || ost.st_size < 0) {
        close(fd);
        fd = -1;
      }
    } else if (errno != ENOENT && errno != EACCES && errno != ELOOP) {
      die("open output");
    }
    if (fd >= 0) {
      if ((unsigned long long)ost.st_size > strtoull(argv[6], NULL, 10)) {
        output = 1;
        close(fd);
      } else {
        if (send_output_fd(4, fd) < 0) {
          close(fd);
          die("send output fd");
        }
        has_output = 1;
        close(fd);
      }
    }
  }
  dprintf(3,
          "{\"exitCode\":%d,\"signal\":%d,\"cpuUs\":%lld,\"peakKb\":%ld,"
          "\"timedOut\":%s,\"outputLimit\":%s,\"oomKilled\":false%s}\n",
          ec, sig, cpu, ru.ru_maxrss, timeout ? "true" : "false",
          output ? "true" : "false",
          files ? (has_output ? ",\"hasOutput\":true"
                              : ",\"hasOutput\":false")
                : "");
  return 0;
}
