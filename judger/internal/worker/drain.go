package worker

import (
	"context"
	"sync"
	"time"
)

// Drain runs stable worker goroutines until the queue has stayed empty for idle.
// Errors stop new polls; in-flight processors finish before the function returns.
func Drain(ctx context.Context, workers int, idle, poll time.Duration, process func(context.Context, int) (bool, error)) (int, error) {
	if workers < 1 {
		workers = 1
	}
	if poll <= 0 {
		poll = 2 * time.Second
	}
	if idle < 0 {
		idle = 0
	}
	stop := make(chan struct{})
	var stopOnce sync.Once
	stopWork := func() { stopOnce.Do(func() { close(stop) }) }
	var mu sync.Mutex
	completed := 0
	var emptySince time.Time
	var firstErr error
	var wg sync.WaitGroup

	for id := 1; id <= workers; id++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for {
				select {
				case <-ctx.Done():
					return
				case <-stop:
					return
				default:
				}
				ok, err := process(ctx, id)
				mu.Lock()
				if err != nil && firstErr == nil {
					firstErr = err
				}
				if ok {
					completed++
					emptySince = time.Time{}
				} else if emptySince.IsZero() {
					emptySince = time.Now()
				}
				mu.Unlock()
				if err != nil {
					stopWork()
					return
				}
				if ok {
					continue
				}
				if idle == 0 {
					return
				}
				mu.Lock()
				if emptySince.IsZero() {
					emptySince = time.Now()
				}
				remaining := idle - time.Since(emptySince)
				mu.Unlock()
				if remaining <= 0 {
					return
				}
				wait := poll
				if remaining > 0 && remaining < wait {
					wait = remaining
				}
				timer := time.NewTimer(wait)
				select {
				case <-ctx.Done():
					timer.Stop()
					return
				case <-stop:
					timer.Stop()
					return
				case <-timer.C:
				}
			}
		}(id)
	}
	wg.Wait()
	stopWork()
	mu.Lock()
	defer mu.Unlock()
	if firstErr != nil {
		return completed, firstErr
	}
	if ctx.Err() != nil {
		return completed, ctx.Err()
	}
	return completed, nil
}
