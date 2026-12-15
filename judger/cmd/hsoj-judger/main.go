package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/client"
	"github.com/WhiteTom233/HsOJ/judger/internal/judge"
	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
	"github.com/WhiteTom233/HsOJ/judger/internal/sandbox"
	"github.com/WhiteTom233/HsOJ/judger/internal/worker"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "__sandbox" {
		if len(os.Args) != 3 {
			log.Fatal("invalid sandbox arguments")
		}
		if err := sandbox.Launch(os.Args[2]); err != nil {
			log.Fatal(err)
		}
		return
	}

	checkMode := flag.Bool("check", false, "check local runner and API heartbeat without claiming jobs")
	onceMode := flag.Bool("once", false, "poll at most one job")
	drainMode := flag.Bool("drain", false, "process jobs until the queue stays empty")
	stdioMode := flag.Bool("stdio-channel", false, "use stdin/stdout as native channel")
	channelMode := flag.Bool("channel", false, "use offline VM virtio channel")
	flag.Parse()
	selected := 0
	for _, enabled := range []bool{*checkMode, *onceMode, *drainMode} {
		if enabled {
			selected++
		}
	}
	if selected > 1 {
		log.Fatal("--check, --once, and --drain are mutually exclusive")
	}
	if (*channelMode || *stdioMode) && selected != 1 {
		log.Fatal("channel mode requires exactly one of --check, --once, or --drain")
	}
	if *channelMode && *stdioMode {
		log.Fatal("--channel and --stdio-channel are mutually exclusive")
	}
	if flag.NArg() != 0 {
		log.Fatal("unexpected positional arguments")
	}
	baseURL := env("HSOJ_BASE_URL", "")
	token := env("HSOJ_NODE_TOKEN", "")
	workDir := env("HSOJ_WORK_DIR", "/var/lib/hsoj-judger")
	cacheGiB := envInt("HSOJ_CACHE_GIB", 4)
	workers := envInt("HSOJ_WORKERS", min(32, max(1, runtime.NumCPU()-1)))
	if os.Getenv("HSOJ_NATIVE_GUARD") != "" {
		if available, ok := memAvailableMiB(); ok {
			workers = min(workers, max(1, (available-512)/1024))
		}
	}
	pollInterval := time.Duration(envInt("HSOJ_POLL_INTERVAL_MS", 2000)) * time.Millisecond
	bwrap := env("HSOJ_BWRAP", "bwrap")
	cgroupRoot := env("HSOJ_CGROUP_ROOT", "")

	if !*channelMode && !*stdioMode && (baseURL == "" || token == "") {
		log.Fatal("HSOJ_BASE_URL and HSOJ_NODE_TOKEN are required")
	}
	if cacheGiB < 1 || cacheGiB > 64 {
		log.Fatal("HSOJ_CACHE_GIB must be between 1 and 64")
	}
	if workers < 1 || workers > 32 {
		log.Fatal("HSOJ_WORKERS must be between 1 and 32")
	}
	if *channelMode {
		workers = 1
	}
	if *onceMode {
		workers = 1
	}
	if _, err := exec.LookPath("g++"); err != nil {
		log.Fatalf("g++ is required: %v", err)
	}
	var api *client.Client
	var err error
	if *stdioMode {
		api = client.NewChannel(stdioChannel{})
	} else if *channelMode {
		device, openErr := os.OpenFile("/dev/vport0p1", os.O_RDWR, 0)
		if openErr != nil {
			log.Fatal("offline channel unavailable")
		}
		defer device.Close()
		api = client.NewChannel(device)
	} else {
		api, err = client.NewForWorkDir(baseURL, token, 30*time.Second, workDir)
	}
	if err != nil {
		log.Fatal("client initialization failed")
	}
	api.SetMachine(machineStats(workers))
	runner, err := sandbox.New(sandbox.Config{Bwrap: bwrap, CgroupRoot: cgroupRoot, NativeGuard: os.Getenv("HSOJ_NATIVE_GUARD")})
	if err != nil {
		log.Fatal(err)
	}
	if err := runner.Check(); err != nil {
		log.Fatal(err)
	}
	if *checkMode {
		if err := api.Heartbeat(context.Background(), nil); err != nil {
			log.Fatal("API heartbeat failed")
		}
		log.Print("runner and API check passed")
		return
	}
	if err := os.MkdirAll(workDir, 0700); err != nil {
		log.Fatal(err)
	}
	engine, err := judge.New(judge.Config{
		WorkDir: workDir, CacheBytes: int64(cacheGiB) * 1024 * 1024 * 1024,
	}, api, runner)
	if err != nil {
		log.Fatal(err)
	}
	stats := engine.Cache.Stats()
	log.Printf("HsOJ judger ready: cache=%d/%d bytes objects=%d", stats.UsedBytes, stats.MaxBytes, stats.Objects)

	if *onceMode || *drainMode {
		boundedCtx, stopBounded := context.WithCancel(context.Background())
		defer stopBounded()
		count := 0
		if *onceMode {
			w := &worker.Worker{ID: 1, Client: api, Engine: engine, PollInterval: pollInterval}
			processed, processErr := w.ProcessOne(boundedCtx)
			if processErr != nil {
				log.Fatal("bounded worker failed")
			}
			if processed {
				count = 1
			}
		} else {
			drainWorkers := workers
			if *channelMode {
				drainWorkers = 1
			}
			log.Printf("workers=%d", drainWorkers)
			drainIdle := drainIdleDuration(os.Getenv("HSOJ_IDLE_SECONDS"))
			count, err = worker.Drain(boundedCtx, drainWorkers, drainIdle, pollInterval, func(ctx context.Context, id int) (bool, error) {
				return (&worker.Worker{ID: id, Client: api, Engine: engine, PollInterval: pollInterval}).ProcessOne(ctx)
			})
			if err != nil {
				log.Fatal("bounded worker failed")
			}
		}
		if *onceMode {
			log.Printf("completed %d jobs", count)
		} else {
			log.Printf("queue empty; completed %d jobs", count)
		}
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var wait sync.WaitGroup
	for i := 0; i < workers; i++ {
		wait.Add(1)
		go func(id int) {
			defer wait.Done()
			(&worker.Worker{ID: id, Client: api, Engine: engine, PollInterval: pollInterval}).Run(ctx)
		}(i + 1)
	}
	<-ctx.Done()
	log.Print("shutdown requested; waiting for active jobs")
	wait.Wait()
}

func env(key, fallback string) string {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	return value
}

func envInt(key string, fallback int) int {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}
	return parsed
}

type stdioChannel struct{}

func (stdioChannel) Read(p []byte) (int, error)  { return os.Stdin.Read(p) }
func (stdioChannel) Write(p []byte) (int, error) { return os.Stdout.Write(p) }
func (stdioChannel) Close() error                { return nil }

func memAvailableMiB() (int, bool) {
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, false
	}
	for _, line := range strings.Split(string(b), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 && fields[0] == "MemAvailable:" {
			kib, err := strconv.Atoi(fields[1])
			if err != nil {
				return 0, false
			}
			return kib / 1024, true
		}
	}
	return 0, false
}

func machineStats(workers int) protocol.Machine {
	m := protocol.Machine{Workers: workers, CPUCores: runtime.NumCPU()}
	if b, err := os.ReadFile("/proc/cpuinfo"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			parts := strings.SplitN(line, ":", 2)
			if len(parts) == 2 && (strings.TrimSpace(parts[0]) == "model name" || strings.TrimSpace(parts[0]) == "Hardware") {
				v := strings.Map(func(r rune) rune {
					if r < 32 || r == 127 {
						return -1
					}
					return r
				}, strings.TrimSpace(parts[1]))
				if len(v) > 80 {
					v = v[:80]
				}
				m.CPUModel = v
				break
			}
		}
	}
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			f := strings.Fields(line)
			if len(f) >= 3 && f[0] == "MemTotal:" {
				if n, e := strconv.Atoi(f[1]); e == nil {
					m.MemoryMiB = n / 1024
				}
				break
			}
		}
	}
	for _, path := range []string{"/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"} {
		if b, err := os.ReadFile(path); err == nil {
			value := strings.TrimSpace(string(b))
			if value == "" || value == "max" {
				continue
			}
			n, err := strconv.ParseInt(value, 10, 64)
			if err == nil && n > 0 {
				limit := int(n / 1024 / 1024)
				if m.MemoryMiB == 0 || limit < m.MemoryMiB {
					m.MemoryMiB = limit
				}
				break
			}
		}
	}
	return m
}

func drainIdleDuration(value string) time.Duration {
	const minimum = 2 * time.Hour
	if value == "" {
		return minimum
	}
	seconds, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	if err != nil || seconds < 0 || seconds > int64((time.Duration(1<<63-1))/time.Second) {
		return minimum
	}
	duration := time.Duration(seconds) * time.Second
	if duration < minimum {
		return minimum
	}
	return duration
}
