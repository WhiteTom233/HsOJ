package judge

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
	"github.com/WhiteTom233/HsOJ/judger/internal/sandbox"
)

type fakeRunner struct {
	results []sandbox.RunResult
	calls   int
}

func (f *fakeRunner) Run(_ context.Context, workspace string, _ []string, _ sandbox.RunLimits) sandbox.RunResult {
	r := f.results[f.calls]
	if f.calls == 0 {
		_ = os.WriteFile(filepath.Join(workspace, "main"), []byte("x"), 0600)
	}
	f.calls++
	return r
}

func testEngine(t *testing.T, runner *fakeRunner) *Engine {
	t.Helper()
	work := t.TempDir()
	e := &Engine{Config: Config{WorkDir: work}, Sandbox: runner}
	return e
}

func compiledRunner(runResults ...sandbox.RunResult) *fakeRunner {
	return &fakeRunner{results: runResults}
}

func TestOutputComparisonIgnoresTrailingWhitespace(t *testing.T) {
	if !sameAnswer([]byte("answer  \r\nsecond\t\n"), []byte("answer\nsecond")) {
		t.Fatal("trailing whitespace should be ignored")
	}
	if sameAnswer([]byte("wrong\n"), []byte("right\n")) {
		t.Fatal("different output should not compare equal")
	}
}

func TestFirstPositive(t *testing.T) {
	if firstPositive(120, 300) != 120 || firstPositive(0, 300) != 300 {
		t.Fatal("unexpected limit fallback")
	}
}

func TestRunInlineCasesReturnsFallbackScore(t *testing.T) {
	runner := compiledRunner(
		sandbox.RunResult{ExitCode: 0},
		sandbox.RunResult{ExitCode: 0, Stdout: []byte("ok")},
		sandbox.RunResult{ExitCode: 0, Stdout: []byte("wrong")},
	)
	e := testEngine(t, runner)
	job := &protocol.Job{
		Source:  "int main(){}",
		Profile: protocol.Profile{Standard: "c++17", Optimization: "-O2"},
		Tests:   []protocol.TestCase{{Input: "", Expected: "ok"}, {Input: "", Expected: "ok"}},
	}
	got := e.Run(context.Background(), job)
	if got.Verdict != "WA" || got.Score != 50 {
		t.Fatalf("expected WA with score 50, got verdict=%s score=%d", got.Verdict, got.Score)
	}
}

func TestRunSetupFailureIsJE(t *testing.T) {
	runner := compiledRunner(sandbox.RunResult{InfrastructureError: true})
	e := testEngine(t, runner)
	job := &protocol.Job{Source: "int main(){}", Profile: protocol.Profile{Standard: "c++17", Optimization: "-O2"}, Tests: []protocol.TestCase{{Input: "", Expected: "ok"}}}
	got := e.Run(context.Background(), job)
	if got.Verdict != "JE" || got.Message != "Judging was interrupted" {
		t.Fatalf("expected safe JE for setup failure, got verdict=%s message=%q", got.Verdict, got.Message)
	}
}
