package sandbox

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type cgroupStats struct {
	cpuUsec    int64
	peakMemory int64
	oomKills   int64
}

func DefaultCgroupRoot() (string, error) {
	data, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "0::") {
			relative := strings.TrimPrefix(strings.TrimSpace(strings.TrimPrefix(line, "0::")), "/")
			return filepath.Join("/sys/fs/cgroup", filepath.FromSlash(relative)), nil
		}
	}
	return "", fmt.Errorf("unified cgroup v2 hierarchy was not found")
}

func writeControl(path, value string) error {
	file, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = io.WriteString(file, value)
	return err
}

func currentCgroupPath() string {
	data, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "0::") {
			return filepath.Clean(filepath.Join("/sys/fs/cgroup", filepath.FromSlash(strings.TrimPrefix(strings.TrimSpace(strings.TrimPrefix(line, "0::")), "/"))))
		}
	}
	return ""
}

func ensureManagerLeaf(root, current string, pid int) error {
	root, _ = filepath.Abs(root)
	current, _ = filepath.Abs(current)
	if root == current && root != "/sys/fs/cgroup" {
		leaf := filepath.Join(root, "hsoj-manager")
		if err := os.Mkdir(leaf, 0700); err != nil && !os.IsExist(err) {
			return fmt.Errorf("create manager cgroup: %w", err)
		}
		if err := writeControl(filepath.Join(leaf, "cgroup.procs"), strconv.Itoa(pid)); err != nil {
			return fmt.Errorf("move process into manager cgroup: %w", err)
		}
	}
	return nil
}

func createCgroup(root, name string, memoryBytes int64, pids int) (string, error) {
	return createCgroupForPID(root, name, memoryBytes, pids, os.Getpid(), currentCgroupPath())
}
func createCgroupForPID(root, name string, memoryBytes int64, pids, pid int, current string) (string, error) {
	if root == "" || strings.ContainsAny(name, "/\\") || name == "" {
		return "", fmt.Errorf("invalid cgroup root or name")
	}
	controllers, err := os.ReadFile(filepath.Join(root, "cgroup.controllers"))
	if err != nil {
		return "", fmt.Errorf("read cgroup.controllers: %w", err)
	}
	available := make(map[string]bool)
	for _, item := range strings.Fields(string(controllers)) {
		available[item] = true
	}
	for _, required := range []string{"cpu", "memory", "pids"} {
		if !available[required] {
			return "", fmt.Errorf("cgroup controller %q is unavailable", required)
		}
	}
	subtreePath := filepath.Join(root, "cgroup.subtree_control")
	subtree, err := os.ReadFile(subtreePath)
	if err != nil {
		return "", fmt.Errorf("read cgroup.subtree_control: %w", err)
	}
	enabled := make(map[string]bool)
	for _, item := range strings.Fields(string(subtree)) {
		enabled[strings.TrimPrefix(item, "+")] = true
	}
	var additions []string
	for _, required := range []string{"cpu", "memory", "pids"} {
		if !enabled[required] {
			additions = append(additions, "+"+required)
		}
	}
	if len(additions) > 0 {
		if err := ensureManagerLeaf(root, current, pid); err != nil {
			return "", err
		}
		if err := writeControl(subtreePath, strings.Join(additions, " ")); err != nil {
			return "", fmt.Errorf("enable delegated cgroup controllers (systemd Delegate=cpu memory pids): %w", err)
		}
	}
	path := filepath.Join(root, "hsoj-"+name)
	if err := os.Mkdir(path, 0700); err != nil {
		return "", fmt.Errorf("create job cgroup: %w", err)
	}
	values := map[string]string{
		"memory.max":       strconv.FormatInt(memoryBytes, 10),
		"memory.swap.max":  "0",
		"pids.max":         strconv.Itoa(pids),
		"cpu.max":          "100000 100000",
		"memory.oom.group": "1",
	}
	for file, value := range values {
		if err := os.WriteFile(filepath.Join(path, file), []byte(value), 0600); err != nil {
			_ = os.Remove(path)
			return "", fmt.Errorf("configure %s: %w", file, err)
		}
	}
	return path, nil
}

func readCgroupStats(path string) cgroupStats {
	var result cgroupStats
	if data, err := os.ReadFile(filepath.Join(path, "cpu.stat")); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) == 2 && fields[0] == "usage_usec" {
				result.cpuUsec, _ = strconv.ParseInt(fields[1], 10, 64)
			}
		}
	}
	if data, err := os.ReadFile(filepath.Join(path, "memory.peak")); err == nil {
		result.peakMemory, _ = strconv.ParseInt(strings.TrimSpace(string(data)), 10, 64)
	} else if data, err := os.ReadFile(filepath.Join(path, "memory.current")); err == nil {
		result.peakMemory, _ = strconv.ParseInt(strings.TrimSpace(string(data)), 10, 64)
	}
	if data, err := os.ReadFile(filepath.Join(path, "memory.events")); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) == 2 && fields[0] == "oom_kill" {
				result.oomKills, _ = strconv.ParseInt(fields[1], 10, 64)
			}
		}
	}
	return result
}

func killCgroup(path string) {
	_ = os.WriteFile(filepath.Join(path, "cgroup.kill"), []byte("1"), 0600)
}

func cleanupCgroup(path string) {
	killCgroup(path)
	_ = os.Remove(path)
}
