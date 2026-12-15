package main

import (
	"testing"
	"time"
)

func TestDrainIdleDuration(t *testing.T) {
	cases := []struct {
		name, value string
		want        time.Duration
	}{
		{"missing", "", 2 * time.Hour},
		{"short", "1", 2 * time.Hour},
		{"zero", "0", 2 * time.Hour},
		{"below minimum", "7199", 2 * time.Hour},
		{"minimum", "7200", 2 * time.Hour},
		{"above minimum", "9000", 9000 * time.Second},
		{"whitespace", " 9000 ", 9000 * time.Second},
		{"overflow", "9223372036854775807", 2 * time.Hour},
		{"invalid", "bad", 2 * time.Hour},
		{"negative", "-1", 2 * time.Hour},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := drainIdleDuration(tc.value); got != tc.want {
				t.Fatalf("got %v want %v", got, tc.want)
			}
		})
	}
}
