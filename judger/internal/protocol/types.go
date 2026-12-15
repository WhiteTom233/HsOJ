package protocol

type Profile struct {
	Compiler     string `json:"compiler"`
	Standard     string `json:"standard"`
	Optimization string `json:"optimization"`
}

type Limits struct {
	TimeMs   int `json:"timeMs"`
	MemoryMb int `json:"memoryMb"`
}

type TestCase struct {
	Input    string `json:"input"`
	Expected string `json:"expected"`
	TimeMs   int    `json:"timeMs,omitempty"`
	MemoryMb int    `json:"memoryMb,omitempty"`
}

type Chunk struct {
	ID    string `json:"id"`
	Bytes int64  `json:"bytes"`
}

type TestdataFile struct {
	Path    string  `json:"path"`
	Content string  `json:"content"`
	Chunks  []Chunk `json:"chunks,omitempty"`
}

type TestdataCase struct {
	Input    string `json:"input"`
	Output   string `json:"output"`
	TimeMs   int    `json:"timeMs,omitempty"`
	MemoryMb int    `json:"memoryMb,omitempty"`
}

type TestdataGroup struct {
	ID        string         `json:"id"`
	Name      string         `json:"name"`
	Score     int            `json:"score"`
	Mode      string         `json:"mode"`
	TimeMs    int            `json:"timeMs,omitempty"`
	MemoryMb  int            `json:"memoryMb,omitempty"`
	DependsOn []string       `json:"dependsOn"`
	Cases     []TestdataCase `json:"cases"`
}

type Testdata struct {
	Files    []TestdataFile  `json:"files"`
	Groups   []TestdataGroup `json:"groups"`
	Subtasks bool            `json:"subtasks"`
	Folders  []string        `json:"folders,omitempty"`
}

type Job struct {
	ProtocolVersion int        `json:"protocolVersion"`
	ID              string     `json:"id"`
	LeaseToken      string     `json:"leaseToken"`
	Attempt         int        `json:"attempt"`
	LeaseUntil      int64      `json:"leaseUntil"`
	Profile         Profile    `json:"profile"`
	Source          string     `json:"source"`
	Tests           []TestCase `json:"tests,omitempty"`
	Limits          Limits     `json:"limits"`
	Testdata        *Testdata  `json:"testdata,omitempty"`
}

type CaseResult struct {
	Verdict  string `json:"verdict"`
	TimeMs   int64  `json:"timeMs,omitempty"`
	MemoryKb int64  `json:"memoryKb,omitempty"`
}

type Result struct {
	Verdict string       `json:"verdict"`
	Score   int          `json:"score"`
	Cases   []CaseResult `json:"cases"`
	Message string       `json:"message,omitempty"`
}

type PollResponse struct {
	Job *Job `json:"job"`
}

type Capabilities struct {
	Profiles []Profile `json:"profiles"`
	Features []string  `json:"features"`
}

type PollRequest struct {
	ProtocolVersion int          `json:"protocolVersion"`
	Capabilities    Capabilities `json:"capabilities"`
	Machine         Machine      `json:"machine"`
}

type Machine struct {
	Workers   int    `json:"workers"`
	CPUCores  int    `json:"cpuCores"`
	CPUModel  string `json:"cpuModel,omitempty"`
	MemoryMiB int    `json:"memoryMiB"`
}

func SupportedProfiles() []Profile {
	standards := []string{"c++11", "c++14", "c++17", "c++20", "c++23"}
	optimizations := []string{"-O0", "-O2"}
	profiles := make([]Profile, 0, len(standards)*len(optimizations))
	for _, standard := range standards {
		for _, optimization := range optimizations {
			profiles = append(profiles, Profile{
				Compiler: "g++", Standard: standard, Optimization: optimization,
			})
		}
	}
	return profiles
}

func PollCapabilities() Capabilities {
	return Capabilities{
		Profiles: SupportedProfiles(),
		Features: []string{"testdata-assets-v1", "case-limits-v1", "memory-usage-v1"},
	}
}
