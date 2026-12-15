package judge

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
	"github.com/WhiteTom233/HsOJ/judger/internal/sandbox"
)

func TestEvaluateRunSpoolAndLargeExpectedBoundaries(t *testing.T) {
	dir := t.TempDir()
	actualPath := filepath.Join(dir, "actual")
	actual, err := os.Create(actualPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := actual.WriteString("answer  \n"); err != nil {
		t.Fatal(err)
	}
	if _, err := actual.Seek(0, 0); err != nil {
		t.Fatal(err)
	}
	expectedPath := filepath.Join(dir, "expected")
	if err := os.WriteFile(expectedPath, []byte("answer"), 0600); err != nil {
		t.Fatal(err)
	}
	verdict, message := evaluateRun(sandbox.RunResult{OutputFile: actual}, expectedPath, false, 1000, 128)
	if verdict != "AC" || message != "" {
		t.Fatalf("spooled stdout comparison: verdict=%s message=%q", verdict, message)
	}

	const limit = int64(1 << 30)
	expected, err := os.Create(filepath.Join(dir, "sparse-expected"))
	if err != nil {
		t.Fatal(err)
	}
	if err := expected.Truncate(limit + 1); err != nil {
		t.Fatal(err)
	}
	name := expected.Name()
	_ = expected.Close()
	verdict, message = evaluateRun(sandbox.RunResult{}, name, false, 1000, 128)
	if verdict != "" || message != "Expected output exceeds the 1 GiB limit" {
		t.Fatalf("over-limit expected: verdict=%s message=%q", verdict, message)
	}
	if err := os.Truncate(name, limit); err != nil {
		t.Fatal(err)
	}
	verdict, message = evaluateRun(sandbox.RunResult{}, name, false, 1000, 128)
	if verdict != "WA" || message != "" {
		t.Fatalf("exact 1 GiB expected: verdict=%s message=%q", verdict, message)
	}
	if err := os.Truncate(name, 0); err != nil {
		t.Fatal(err)
	}
	verdict, message = evaluateRun(sandbox.RunResult{}, name, false, 1000, 128)
	if verdict != "AC" || message != "" {
		t.Fatalf("zero-length expected: verdict=%s message=%q", verdict, message)
	}
}

func TestFileIOExactOneGiBSparseOutputCompared(t *testing.T) {
	engine := nativeFileIOEngine(t)
	source := `#include <cstdio>
int main(){ FILE *f=fopen("sum.out","w"); if(!f)return 2; if(fseek(f,1LL*1024*1024*1024-1,SEEK_SET)!=0)return 3; fputc('x',f); fclose(f); }`
	got := engine.Run(context.Background(), fileIOJob(source, protocol.TestCase{Input: "", Expected: "tiny"}))
	if got.Verdict != "WA" {
		t.Fatalf("1 GiB sparse output verdict=%s msg=%q", got.Verdict, got.Message)
	}
}

func TestLargeStdoutIsCompared(t *testing.T) {
	engine := nativeFileIOEngine(t)
	job := &protocol.Job{Source: `#include <cstdio>
int main(){ char b[65536]; for(int i=0;i<sizeof(b);++i)b[i]='x'; for(int i=0;i<1040;++i) if(fwrite(b,1,sizeof(b),stdout)!=sizeof(b))return 2; }`, Profile: protocol.Profile{Standard: "c++17", Optimization: "-O0"}, Limits: protocol.Limits{TimeMs: 15000, MemoryMb: 256}, Tests: []protocol.TestCase{{Input: "", Expected: "tiny"}}}
	got := engine.Run(context.Background(), job)
	if got.Verdict != "WA" {
		t.Fatalf("large stdout verdict=%s msg=%q", got.Verdict, got.Message)
	}
}

func TestLargeOutputLimits(t *testing.T) {
	if os.Getenv("HSOJ_LARGE_OUTPUT_TEST") != "1" {
		t.Skip("set HSOJ_LARGE_OUTPUT_TEST=1 to run 1 GiB integration cases")
	}
	engine := nativeFileIOEngine(t)
	source := `#include <cstdio>
#include <cstring>
int main(){ char mode=0; if(scanf("%c",&mode)!=1)return 2; static char zeros[65536]={0};
 for(int i=0;i<16384;i++){ FILE *f=(mode=='c'||mode=='d')?stderr:stdout; if(fwrite(zeros,1,sizeof(zeros),f)!=sizeof(zeros))return 3; }
 if(mode=='b'||mode=='d') fputc(0,(mode=='d')?stderr:stdout);
 if(mode=='a'||mode=='b') return 0; return fwrite("ok",1,2,stdout)==2?0:4;
}`
	job := &protocol.Job{Source: source, Profile: protocol.Profile{Standard: "c++17", Optimization: "-O0"}, Limits: protocol.Limits{TimeMs: 20000, MemoryMb: 256}, Tests: []protocol.TestCase{
		{Input: "a", Expected: "tiny"}, {Input: "b", Expected: "tiny"}, {Input: "c", Expected: "ok"}, {Input: "d", Expected: "ok"},
	}}
	got := engine.Run(context.Background(), job)
	want := []string{"WA", "OLE", "AC", "OLE"}
	if len(got.Cases) != len(want) {
		t.Fatalf("got %d cases: %+v", len(got.Cases), got)
	}
	for i, w := range want {
		if got.Cases[i].Verdict != w {
			t.Errorf("case %d verdict=%s want %s (overall %s)", i, got.Cases[i].Verdict, w, got.Verdict)
		}
	}
}
