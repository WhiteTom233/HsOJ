package judge

import (
	"context"
	"os"
	"testing"

	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
	"github.com/WhiteTom233/HsOJ/judger/internal/sandbox"
)

func nativeFileIOEngine(t *testing.T) *Engine {
	t.Helper()
	guard := os.Getenv("HSOJ_NATIVE_GUARD")
	if guard == "" {
		t.Skip("HSOJ_NATIVE_GUARD is not configured")
	}
	runner, err := sandbox.New(sandbox.Config{NativeGuard: guard})
	if err != nil {
		t.Fatalf("create native sandbox: %v", err)
	}
	engine, err := New(Config{WorkDir: t.TempDir(), CacheBytes: 16 << 20}, nil, runner)
	if err != nil {
		t.Fatalf("create judge engine: %v", err)
	}
	return engine
}

func fileIOJob(source string, cases ...protocol.TestCase) *protocol.Job {
	return &protocol.Job{
		Source:  source,
		Profile: protocol.Profile{Standard: "c++17", Optimization: "-O0"},
		Limits:  protocol.Limits{TimeMs: 5000, MemoryMb: 256},
		Tests:   cases,
		FileIO:  &protocol.FileIO{Input: "sum.in", Output: "sum.out"},
	}
}

func TestFileIOFreopenAndIsolation(t *testing.T) {
	engine := nativeFileIOEngine(t)
	source := `#include <cstdio>
int main(){ if(freopen("sum.in","r",stdin)==nullptr)return 7; if(freopen("sum.out","w",stdout)==nullptr)return 8; int a,b; if(!(scanf("%d%d",&a,&b)==2))return 9; printf("%d\n",a+b); return 0; }`
	got := engine.Run(context.Background(), fileIOJob(source,
		protocol.TestCase{Input: "2 3", Expected: "5\n"},
		protocol.TestCase{Input: "7 8", Expected: "15"},
	))
	if got.Verdict != "AC" || len(got.Cases) != 2 {
		t.Fatalf("freopen file I/O verdict=%s cases=%+v msg=%q", got.Verdict, got.Cases, got.Message)
	}
}

func TestFileIOFstreamAndEmptyOutput(t *testing.T) {
	engine := nativeFileIOEngine(t)
	source := `#include <fstream>
int main(){std::ifstream in("sum.in"); std::ofstream out("sum.out"); int a,b; if(!(in>>a>>b))return 2; out<<a+b<<"  \n";}`
	got := engine.Run(context.Background(), fileIOJob(source, protocol.TestCase{Input: "3 4", Expected: "7"}))
	if got.Verdict != "AC" {
		t.Fatalf("fstream verdict=%s msg=%q", got.Verdict, got.Message)
	}

	empty := engine.Run(context.Background(), fileIOJob(`#include <fstream>
int main(){std::ofstream out("sum.out");}`, protocol.TestCase{Input: "", Expected: ""}))
	if empty.Verdict != "AC" {
		t.Fatalf("empty created output verdict=%s msg=%q", empty.Verdict, empty.Message)
	}
}

func TestFileIOMissingOrWrongOutputIsWA(t *testing.T) {
	engine := nativeFileIOEngine(t)
	missing := engine.Run(context.Background(), fileIOJob(`#include <fstream>
int main(){}`, protocol.TestCase{Input: "", Expected: ""}))
	if missing.Verdict != "WA" {
		t.Fatalf("missing output verdict=%s msg=%q", missing.Verdict, missing.Message)
	}
	wrong := engine.Run(context.Background(), fileIOJob(`#include <fstream>
int main(){std::ofstream out("wrong.out");out<<"ok";}`, protocol.TestCase{Input: "", Expected: "ok"}))
	if wrong.Verdict != "WA" {
		t.Fatalf("wrong filename verdict=%s msg=%q", wrong.Verdict, wrong.Message)
	}
}

func TestFileIOReadOnlyAndStdinEOF(t *testing.T) {
	engine := nativeFileIOEngine(t)
	source := `#include <fstream>
#include <iostream>
int main(){char c; if(std::cin.get(c))return 2; std::ifstream in("sum.in"); int n; in>>n; in.close(); std::ofstream mutate("sum.in"); if(mutate)return 3; std::ofstream out("sum.out"); out<<n;}`
	got := engine.Run(context.Background(), fileIOJob(source, protocol.TestCase{Input: "42", Expected: "42"}))
	if got.Verdict != "AC" {
		t.Fatalf("stdin/read-only verdict=%s msg=%q", got.Verdict, got.Message)
	}
}

func TestFileIONonzeroAndInvalidConfig(t *testing.T) {
	engine := nativeFileIOEngine(t)
	failed := engine.Run(context.Background(), fileIOJob(`#include <fstream>
int main(){std::ofstream out("sum.out");out<<"x";return 1;}`, protocol.TestCase{Input: "", Expected: "x"}))
	if failed.Verdict != "RE" {
		t.Fatalf("nonzero verdict=%s msg=%q", failed.Verdict, failed.Message)
	}

}

func TestFileIOInvalidConfig(t *testing.T) {
	fast := testEngine(t, compiledRunner())
	bad := fileIOJob("this is not valid C++", protocol.TestCase{Input: "", Expected: ""})
	bad.FileIO.Input = "../bad"
	result := fast.Run(context.Background(), bad)
	if result.Verdict != "JE" {
		t.Fatalf("invalid config should fail before compile: verdict=%s msg=%q", result.Verdict, result.Message)
	}
}

func TestFileIOConsecutiveCasesDoNotReuseOutputOrStdout(t *testing.T) {
	engine := nativeFileIOEngine(t)
	source := `#include <fstream>
#include <iostream>
int main(){ std::ifstream in("sum.in"); int a,b; in>>a>>b; if(a==1){std::ofstream out("sum.out");out<<a+b;} else {std::cout<<a+b;} }`
	got := engine.Run(context.Background(), fileIOJob(source,
		protocol.TestCase{Input: "1 2", Expected: "3"},
		protocol.TestCase{Input: "2 1", Expected: "3"},
	))
	if got.Verdict != "WA" || len(got.Cases) != 2 || got.Cases[0].Verdict != "AC" || got.Cases[1].Verdict != "WA" {
		t.Fatalf("consecutive file I/O verdict=%s cases=%+v msg=%q", got.Verdict, got.Cases, got.Message)
	}
}

func TestFileIOSparseOutputHitsOutputLimit(t *testing.T) {
	engine := nativeFileIOEngine(t)
	source := `#include <cstdio>
int main(){ FILE *f=fopen("sum.out","w"); if(!f)return 2; if(fseek(f,1LL*1024*1024*1024,SEEK_SET)!=0)return 3; fputc('x',f); fclose(f); }`
	got := engine.Run(context.Background(), fileIOJob(source, protocol.TestCase{Input: "", Expected: ""}))
	if got.Verdict != "OLE" {
		t.Fatalf("sparse output verdict=%s msg=%q", got.Verdict, got.Message)
	}
}
