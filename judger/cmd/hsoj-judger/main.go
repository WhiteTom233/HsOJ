package main

import (
	"context"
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

	baseURL := env("HSOJ_BASE_URL", "")
	token := env("HSOJ_NODE_TOKEN", "")
	workDir := env("HSOJ_WORK_DIR", "/var/lib/hsoj-judger")
	cacheGiB := envInt("HSOJ_CACHE_GIB", 4)
	workers := envInt("HSOJ_WORKERS", 2)
	pollInterval := time.Duration(envInt("HSOJ_POLL_INTERVAL_MS", 2000)) * time.Millisecond
	bwrap := env("HSOJ_BWRAP", "bwrap")
	cgroupRoot := env("HSOJ_CGROUP_ROOT", "")

	if baseURL == "" || token == "" {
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
	api, err := client.New(baseURL, token, 30*time.Second)
	if err != nil {
		log.Fatal(err)
	}
	runner, err := sandbox.New(sandbox.Config{Bwrap: bwrap, CgroupRoot: cgroupRoot})
	if err != nil {
		log.Fatal(err)
	}
	if err := runner.Check(); err != nil {
		log.Fatal(err)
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
