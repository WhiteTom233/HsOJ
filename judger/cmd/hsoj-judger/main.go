package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/client"
	"github.com/WhiteTom233/HsOJ/judger/internal/judge"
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
	drainMode := flag.Bool("drain", false, "process serially until the first empty poll")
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
	if *channelMode && selected != 1 {
		log.Fatal("--channel requires exactly one of --check, --once, or --drain")
	}
	if flag.NArg() != 0 {
		log.Fatal("unexpected positional arguments")
	}
	baseURL := env("HSOJ_BASE_URL", "")
	token := env("HSOJ_NODE_TOKEN", "")
	workDir := env("HSOJ_WORK_DIR", "/var/lib/hsoj-judger")
	cacheGiB := envInt("HSOJ_CACHE_GIB", 4)
	workers := envInt("HSOJ_WORKERS", 2)
	pollInterval := time.Duration(envInt("HSOJ_POLL_INTERVAL_MS", 2000)) * time.Millisecond
	bwrap := env("HSOJ_BWRAP", "bwrap")
	cgroupRoot := env("HSOJ_CGROUP_ROOT", "")

	if !*channelMode && (baseURL == "" || token == "") {
		log.Fatal("HSOJ_BASE_URL and HSOJ_NODE_TOKEN are required")
	}
	if cacheGiB < 1 || cacheGiB > 64 {
		log.Fatal("HSOJ_CACHE_GIB must be between 1 and 64")
	}
	if workers < 1 || workers > 32 {
		log.Fatal("HSOJ_WORKERS must be between 1 and 32")
	}
	if _, err := exec.LookPath("g++"); err != nil {
		log.Fatalf("g++ is required: %v", err)
	}
	var api *client.Client
	var err error
	if *channelMode {
		device, openErr := os.OpenFile("/dev/vport0p1", os.O_RDWR, 0)
		if openErr != nil {
			log.Fatal("offline channel unavailable")
		}
		defer device.Close()
		api = client.NewChannel(device)
	} else {
		api, err = client.New(baseURL, token, 30*time.Second)
	}
	if err != nil {
		log.Fatal("client initialization failed")
	}
	runner, err := sandbox.New(sandbox.Config{Bwrap: bwrap, CgroupRoot: cgroupRoot})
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
		w := &worker.Worker{ID: 1, Client: api, Engine: engine, PollInterval: pollInterval}
		count := 0
		for {
			processed, processErr := w.ProcessOne(boundedCtx)
			if processErr != nil {
				log.Fatal("bounded worker failed")
			}
			if !processed {
				log.Printf("queue empty; completed %d jobs", count)
				return
			}
			count++
			log.Printf("completed %d jobs", count)
			if *onceMode {
				return
			}
		}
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
