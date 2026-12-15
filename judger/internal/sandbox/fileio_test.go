package sandbox

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func TestFileIOUsesReadOnlyZeroCopyInput(t *testing.T) {
	guard := os.Getenv("HSOJ_NATIVE_GUARD")
	if guard == "" {
		t.Skip("HSOJ_NATIVE_GUARD is not set")
	}
	runner, err := New(Config{NativeGuard: guard})
	if err != nil {
		t.Fatalf("sandbox.New: %v", err)
	}
	base := t.TempDir()
	workspace := filepath.Join(base, "work")
	if err := os.Mkdir(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	inputPath := filepath.Join(base, "large-input")
	input, err := os.Create(inputPath)
	if err != nil {
		t.Fatal(err)
	}
	const size int64 = 512 << 20
	if _, err := input.WriteAt([]byte("Z"), size-1); err != nil {
		t.Fatal(err)
	}
	if err := input.Truncate(size); err != nil {
		t.Fatal(err)
	}
	var sourceStat syscall.Stat_t
	if err := syscall.Stat(inputPath, &sourceStat); err != nil {
		t.Fatal(err)
	}
	if err := input.Close(); err != nil {
		t.Fatal(err)
	}

	source := `#include <cstdio>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
int main(int argc,char**){
 if(argc!=1 || fcntl(3,F_GETFD)!=-1 || fcntl(4,F_GETFD)!=-1)return 16;
 struct stat st{}; FILE* in=fopen("payload.in","rb"); if(!in)return 10;
 if(fstat(fileno(in),&st))return 11;
 if(fseek(in,-1,SEEK_END))return 12; int c=fgetc(in); if(c==EOF)return 13;
 FILE* out=fopen("result.out","w"); if(!out)return 14;
 fprintf(out,"%llu:%llu:%lld:%c\n",(unsigned long long)st.st_dev,(unsigned long long)st.st_ino,(long long)st.st_size,c);
 fclose(out); fclose(in);
 return access("/work/main.cpp",F_OK)==0 || access("/work/other",F_OK)==0 ? 15 : 0;
}`
	if err := os.WriteFile(filepath.Join(workspace, "main.cpp"), []byte(source), 0600); err != nil {
		t.Fatal(err)
	}
	compiled := runner.Run(context.Background(), workspace, []string{"g++", "-std=c++17", "-O0", "-o", "/work/main", "/work/main.cpp"}, RunLimits{WallTime: 30 * time.Second, MemoryMB: 512, OutputCap: 1 << 20})
	if compiled.InfrastructureError || compiled.ExitCode != 0 {
		t.Fatalf("compile failed: %+v", compiled)
	}
	result := runner.Run(context.Background(), workspace, []string{"/build/main"}, RunLimits{
		WallTime: 5 * time.Second, MemoryMB: 128, OutputCap: 1 << 20, ReadOnlyWorkspace: true,
		FileIO: &FileIO{InputPath: inputPath, InputName: "payload.in", OutputName: "result.out"},
	})
	if result.InfrastructureError || result.ExitCode != 0 {
		t.Fatalf("program failed: exit=%d stderr=%s infra=%v", result.ExitCode, result.Stderr, result.InfrastructureError)
	}
	if result.OutputFile == nil {
		t.Fatal("sandbox did not return output file")
	}
	defer result.OutputFile.Close()
	buf, err := io.ReadAll(result.OutputFile)
	if err != nil {
		t.Fatal(err)
	}
	want := fmt.Sprintf("%d:%d:%d:Z\n", uint64(sourceStat.Dev), sourceStat.Ino, size)
	if string(buf) != want {
		t.Fatalf("input identity differs (copy or changed inode): got %q want %q", buf, want)
	}
}
