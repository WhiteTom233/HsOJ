package worker

import (
	"context"
	"log"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/client"
	"github.com/WhiteTom233/HsOJ/judger/internal/judge"
	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
)

type Worker struct {
	ID           int
	Client       *client.Client
	Engine       *judge.Engine
	PollInterval time.Duration
}

func (w *Worker) Run(ctx context.Context) {
	if w.PollInterval <= 0 {
		w.PollInterval = 2 * time.Second
	}
	for ctx.Err() == nil {
		pollCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		job, err := w.Client.Poll(pollCtx)
		cancel()
		if err != nil {
			log.Printf("worker %d poll: %v", w.ID, err)
			sleep(ctx, w.PollInterval)
			continue
		}
		if job == nil {
			sleep(ctx, w.PollInterval)
			continue
		}
		log.Printf("worker %d claimed submission %s attempt=%d profile=%s %s", w.ID, job.ID, job.Attempt, job.Profile.Standard, job.Profile.Optimization)
		result := w.runWithHeartbeat(ctx, job)
		finishCtx, finishCancel := context.WithTimeout(context.Background(), 30*time.Second)
		if err := w.Client.Finish(finishCtx, job, result); err != nil {
			log.Printf("worker %d finish %s: %v", w.ID, job.ID, err)
		}
		finishCancel()
	}
}

func (w *Worker) runWithHeartbeat(ctx context.Context, job *protocol.Job) protocol.Result {
	jobCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	heartbeatDone := make(chan struct{})
	go func() {
		defer close(heartbeatDone)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-jobCtx.Done():
				return
			case <-ticker.C:
				heartbeatCtx, heartbeatCancel := context.WithTimeout(jobCtx, 10*time.Second)
				err := w.Client.Heartbeat(heartbeatCtx, job)
				heartbeatCancel()
				if err != nil {
					log.Printf("worker %d heartbeat %s: %v", w.ID, job.ID, err)
					cancel()
					return
				}
			}
		}
	}()
	result := w.Engine.Run(jobCtx, job)
	cancel()
	<-heartbeatDone
	return result
}

func sleep(ctx context.Context, duration time.Duration) {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
}
