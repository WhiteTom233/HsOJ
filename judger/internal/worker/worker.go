package worker

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/client"
	"github.com/WhiteTom233/HsOJ/judger/internal/judge"
	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
)

type leaseState uint8

const (
	leaseCurrent leaseState = iota
	leaseSuperseded
	leaseLost
)

type Worker struct {
	ID           int
	Client       *client.Client
	Engine       *judge.Engine
	PollInterval time.Duration
}

func (w *Worker) ProcessOne(ctx context.Context) (bool, error) {
	job, err := w.Client.Poll(ctx)
	if err != nil {
		return false, err
	}
	if job == nil {
		return false, nil
	}
	log.Printf("worker %d claimed submission %s attempt=%d", w.ID, job.ID, job.Attempt)
	result, lost := w.runWithHeartbeat(ctx, job)
	if lost == leaseSuperseded {
		return false, nil
	}
	if lost == leaseLost {
		return false, fmt.Errorf("job lease lost")
	}
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	finishCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := w.Client.Finish(finishCtx, job, result); err != nil {
		var status *client.StatusError
		if errors.As(err, &status) && status.Code == 409 {
			return false, nil
		}
		return true, err
	}
	return true, nil
}
func (w *Worker) Run(ctx context.Context) {
	if w.PollInterval <= 0 {
		w.PollInterval = 2 * time.Second
	}
	for ctx.Err() == nil {
		processed, err := w.ProcessOne(ctx)
		if err != nil {
			log.Printf("worker %d: %v", w.ID, err)
		}
		if !processed {
			sleep(ctx, w.PollInterval)
		}
	}
}
func (w *Worker) runWithHeartbeat(ctx context.Context, job *protocol.Job) (protocol.Result, leaseState) {
	jobCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	lost := make(chan leaseState, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		fails := 0
		for {
			select {
			case <-jobCtx.Done():
				return
			case <-ticker.C:
				hctx, hcancel := context.WithTimeout(jobCtx, 10*time.Second)
				err := w.Client.Heartbeat(hctx, job)
				hcancel()
				if err != nil {
					var status *client.StatusError
					if errors.As(err, &status) && status.Code == 409 {
						lost <- leaseSuperseded
						cancel()
						return
					}
					if errors.As(err, &status) && (status.Code == 401 || status.Code == 403) {
						lost <- leaseLost
						cancel()
						return
					}
					fails++
					if fails >= 3 {
						lost <- leaseLost
						cancel()
						return
					}
				} else {
					fails = 0
				}
			}
		}
	}()
	result := w.Engine.Run(jobCtx, job)
	cancel()
	<-done
	select {
	case l := <-lost:
		return result, l
	default:
		if ctx.Err() != nil {
			return result, leaseLost
		}
		return result, leaseCurrent
	}
}
func sleep(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}
