package main

import (
	"bytes"
	"context"
	"debug/buildinfo"
	"debug/elf"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"
)

func put(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0644); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0644); err != nil {
		t.Fatal(err)
	}
}

func encoded(t *testing.T, value any) []byte {
	t.Helper()
	b, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func syntheticAge(t *testing.T, info *debug.BuildInfo) []byte {
	t.Helper()
	blob := append([]byte("\xff Go buildinf:\x08\x02"), make([]byte, 16)...)
	for _, s := range []string{info.GoVersion, strings.Repeat("x", 16) + info.String() + strings.Repeat("x", 16)} {
		blob = binary.AppendUvarint(blob, uint64(len(s)))
		blob = append(blob, []byte(s)...)
	}
	var b bytes.Buffer
	header := elf.Header64{Ident: [16]byte{0x7f, 'E', 'L', 'F', 2, 1, 1}, Type: 2, Machine: 62, Version: 1, Ehsize: 64, Phoff: 64, Phentsize: 56, Phnum: 1, Shoff: 128, Shentsize: 64, Shnum: 3, Shstrndx: 1}
	segment := elf.Prog64{Type: 1, Flags: 6, Off: 4096, Vaddr: 0x400000, Filesz: uint64(len(blob)), Memsz: uint64(len(blob)), Align: 4096}
	if err := binary.Write(&b, binary.LittleEndian, header); err != nil {
		t.Fatal(err)
	}
	if err := binary.Write(&b, binary.LittleEndian, segment); err != nil {
		t.Fatal(err)
	}
	b.Write(make([]byte, 128-b.Len()))
	names := []byte("\x00.shstrtab\x00.go.buildinfo\x00")
	for _, section := range []elf.Section64{{}, {Name: 1, Type: 3, Off: 320, Size: uint64(len(names))}, {Name: 11, Type: 1, Flags: 3, Addr: 0x400000, Off: 4096, Size: uint64(len(blob)), Addralign: 16}} {
		if err := binary.Write(&b, binary.LittleEndian, section); err != nil {
			t.Fatal(err)
		}
	}
	b.Write(names)
	b.Write(make([]byte, 4096-b.Len()))
	b.Write(blob)
	return b.Bytes()
}

type fixture struct {
	root        string
	cache       string
	lock        Lock
	sources     Sources
	bodies      map[string][]byte
	lockPath    string
	sourcesPath string
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	base := t.TempDir()
	f := fixture{root: filepath.Join(base, "root"), cache: filepath.Join(base, "cache"), bodies: map[string][]byte{}, lockPath: filepath.Join(base, "lock.json"), sourcesPath: filepath.Join(base, "sources.json")}
	info := &debug.BuildInfo{GoVersion: "go1.27.0", Path: "filippo.io/age/cmd/age", Main: debug.Module{Path: "filippo.io/age", Version: "v1.4.0"}, Deps: []*debug.Module{{Path: "example.org/fixture", Version: "v1.2.3", Sum: "h1:fixture"}}, Settings: []debug.BuildSetting{{Key: "GOARCH", Value: "amd64"}, {Key: "GOOS", Value: "linux"}}}
	age := syntheticAge(t, info)
	put(t, filepath.Join(f.root, "usr/local/bin/age"), age)
	parsed, err := buildinfo.ReadFile(filepath.Join(f.root, "usr/local/bin/age"))
	if err != nil {
		t.Fatal(err)
	}
	f.lock = Lock{Schema: 1, Platform: "linux/amd64", AgeBuild: parsed, AgeNoticesSHA256: sha256Hex([]byte("module notices")), Packages: []Package{{Name: "libfixture1", Version: "1.2-3", Source: "fixture", SourceVersion: "1.2-3", CopyrightSHA256: sha256Hex([]byte("fixture copyright")), License: "MIT"}}}
	put(t, filepath.Join(f.root, "usr/share/licenses/libfixture1"), []byte("fixture copyright"))
	put(t, filepath.Join(f.root, "usr/share/licenses/age-go-modules"), []byte("module notices"))
	for _, name := range []string{"age", "node"} {
		version, source := "v1.4.0", "filippo.io/age"
		body := age
		if name == "node" {
			version, source, body = "v24.0.0", "node", []byte("node fixture")
		}
		put(t, filepath.Join(f.root, "usr/local/bin/"+name), body)
		put(t, filepath.Join(f.root, "usr/share/licenses/"+name), []byte(name+" copyright"))
		f.lock.Artifacts = append(f.lock.Artifacts, Artifact{Name: name, Version: version, Source: source, SourceVersion: version, Path: "usr/local/bin/" + name, SHA256: sha256Hex(body), CopyrightPath: "usr/share/licenses/" + name, CopyrightSHA256: sha256Hex([]byte(name + " copyright")), License: "BSD-3-Clause"})
	}
	f.sources.Schema = 1
	for _, identity := range [][2]string{{"fixture", "1.2-3"}, {"filippo.io/age", "v1.4.0"}, {"node", "v24.0.0"}, {"Go standard library", "go1.27.0"}, {"example.org/fixture", "v1.2.3"}} {
		name := strings.ReplaceAll(strings.ReplaceAll(identity[0], "/", "-"), " ", "-") + ".tar.gz"
		body := []byte("recorded synthetic source: " + identity[0])
		file := SourceFile{Name: name, URL: "https://sources.invalid/" + name, Size: int64(len(body)), SHA256: sha256Hex(body)}
		source := Source{Package: identity[0], Version: identity[1], URL: file.URL, Files: []SourceFile{file}}
		f.bodies[file.URL] = body
		put(t, cachePath(f.cache, file), body)
		if source.Package == "fixture" {
			body := []byte(fmt.Sprintf("Source: fixture\nVersion: 1.2-3\nChecksums-Sha256:\n %s %d %s\n", file.SHA256, file.Size, file.Name))
			dsc := SourceFile{Name: "fixture_1.2-3.dsc", URL: "https://sources.invalid/fixture_1.2-3.dsc", Size: int64(len(body)), SHA256: sha256Hex(body)}
			source.Descriptor = dsc.Name
			source.Files = append(source.Files, dsc)
			f.bodies[dsc.URL] = body
			put(t, cachePath(f.cache, dsc), body)
		}
		f.sources.Sources = append(f.sources.Sources, source)
	}
	put(t, filepath.Join(f.root, "usr/share/licenses/PACKAGES.tsv"), []byte(packageRows(f.lock)))
	if err := writeInventory(f.root, f.lock, f.sources); err != nil {
		t.Fatal(err)
	}
	f.save(t)
	return f
}

func (f fixture) save(t *testing.T) {
	put(t, f.lockPath, encoded(t, f.lock))
	put(t, f.sourcesPath, encoded(t, f.sources))
}

func requireError(t *testing.T, err error, contains string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), contains) {
		t.Fatalf("expected error containing %q, got %v", contains, err)
	}
}

func TestRecordedFixturePassesOffline(t *testing.T) {
	f := newFixture(t)
	if err := run([]string{"verify-root", f.root, f.lockPath, f.sourcesPath}); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"check-sources", f.root, f.lockPath, f.sourcesPath, f.cache}); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"prepare-mirror", f.lockPath, f.sourcesPath, f.cache, filepath.Join(t.TempDir(), "out")}); err != nil {
		t.Fatal(err)
	}
}

func TestPackageMismatches(t *testing.T) {
	for name, mutate := range map[string]func(*fixture){
		"wrong binary version": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/PACKAGES.tsv"), []byte(strings.ReplaceAll(packageRows(f.lock), "libfixture1\t1.2-3", "libfixture1\t1.2-4")))
		},
		"wrong source version": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/PACKAGES.tsv"), []byte(strings.ReplaceAll(packageRows(f.lock), "fixture\t1.2-3", "fixture\t1.2-4")))
		},
		"wrong source package": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/PACKAGES.tsv"), []byte(strings.ReplaceAll(packageRows(f.lock), "\tfixture\t", "\tother\t")))
		},
		"unexpected package": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/PACKAGES.tsv"), []byte(packageRows(f.lock)+"unexpected\t1\tunexpected\t1\n"))
		},
		"duplicate package": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/PACKAGES.tsv"), []byte(packageRows(f.lock)+packageRows(f.lock)))
		},
		"empty package inventory": func(f *fixture) { put(t, filepath.Join(f.root, "usr/share/licenses/PACKAGES.tsv"), nil) },
		"copyright checksum": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/libfixture1"), []byte("changed copyright"))
		},
		"chosen license": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/LICENSES.tsv"), []byte("unapproved license"))
		},
		"source address": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/SOURCES.tsv"), []byte("missing record"))
		},
		"node version bytes": func(f *fixture) { put(t, filepath.Join(f.root, "usr/local/bin/node"), []byte("other node version")) },
		"age checksum": func(f *fixture) {
			p := filepath.Join(f.root, "usr/local/bin/age")
			b, _ := os.ReadFile(p)
			b[0x100] = 1
			put(t, p, b)
		},
		"artifact copyright": func(f *fixture) { put(t, filepath.Join(f.root, "usr/share/licenses/age"), []byte("changed copyright")) },
		"module notice checksum": func(f *fixture) {
			put(t, filepath.Join(f.root, "usr/share/licenses/age-go-modules"), []byte("changed notices"))
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			mutate(&f)
			if err := verifyRoot(f.root, f.lock, f.sources); err == nil {
				t.Fatal("accepted mismatch")
			}
		})
	}
}

func TestMissingImageInputs(t *testing.T) {
	for _, path := range []string{"usr/share/licenses/PACKAGES.tsv", "usr/share/licenses/SOURCES.tsv", "usr/share/licenses/LICENSES.tsv", "usr/share/licenses/libfixture1", "usr/share/licenses/age", "usr/share/licenses/node", "usr/share/licenses/age-go-modules", "usr/local/bin/age", "usr/local/bin/node"} {
		t.Run(path, func(t *testing.T) {
			f := newFixture(t)
			if err := os.Remove(filepath.Join(f.root, path)); err != nil {
				t.Fatal(err)
			}
			if err := verifyRoot(f.root, f.lock, f.sources); err == nil {
				t.Fatal("accepted missing input")
			}
		})
	}
}

func TestAgeMetadataIsReadNotExecuted(t *testing.T) {
	for name, mutate := range map[string]func(*debug.BuildInfo){
		"toolchain":           func(b *debug.BuildInfo) { b.GoVersion = "go1.28.0" },
		"module identity":     func(b *debug.BuildInfo) { b.Path = "example.org/unapproved" },
		"main version":        func(b *debug.BuildInfo) { b.Main.Version = "v1.4.1" },
		"dependency version":  func(b *debug.BuildInfo) { b.Deps[0].Version = "v1.2.4" },
		"dependency checksum": func(b *debug.BuildInfo) { b.Deps[0].Sum = "h1:other" },
		"unapproved module": func(b *debug.BuildInfo) {
			b.Deps = append(b.Deps, &debug.Module{Path: "example.org/unapproved", Version: "v1.0.0", Sum: "h1:unexpected"})
		},
		"missing module": func(b *debug.BuildInfo) { b.Deps = nil },
		"replacement": func(b *debug.BuildInfo) {
			b.Deps[0].Replace = &debug.Module{Path: "example.org/replacement", Version: "v1.0.0"}
		},
		"architecture": func(b *debug.BuildInfo) { b.Settings[0].Value = "arm64" },
		"settings":     func(b *debug.BuildInfo) { b.Settings = nil },
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			var actual debug.BuildInfo
			if err := json.Unmarshal(encoded(t, f.lock.AgeBuild), &actual); err != nil {
				t.Fatal(err)
			}
			mutate(&actual)
			put(t, filepath.Join(f.root, "usr/local/bin/age"), syntheticAge(t, &actual))
			requireError(t, verifyAge(f.root, f.lock), "unapproved age build metadata")
		})
	}
	for _, b := range [][]byte{nil, []byte("#!/bin/sh\nexit 0\n"), make([]byte, 100)} {
		f := newFixture(t)
		put(t, filepath.Join(f.root, "usr/local/bin/age"), b)
		requireError(t, verifyAge(f.root, f.lock), "absent or invalid age build metadata")
	}
}

func TestInvalidLocksFailClosed(t *testing.T) {
	for name, mutate := range map[string]func(*fixture){
		"missing package lock":       func(f *fixture) { f.lock.Packages = nil },
		"missing metadata":           func(f *fixture) { f.lock.AgeBuild = nil },
		"missing module metadata":    func(f *fixture) { f.lock.AgeBuild.Deps[0] = nil },
		"missing notices checksum":   func(f *fixture) { f.lock.AgeNoticesSHA256 = "" },
		"missing artifacts":          func(f *fixture) { f.lock.Artifacts = nil },
		"missing source record":      func(f *fixture) { f.sources.Sources = f.sources.Sources[1:] },
		"missing source files":       func(f *fixture) { f.sources.Sources[0].Files = nil },
		"missing source url":         func(f *fixture) { f.sources.Sources[0].URL = "" },
		"missing checksum":           func(f *fixture) { f.sources.Sources[0].Files[0].SHA256 = "" },
		"missing copyright checksum": func(f *fixture) { f.lock.Packages[0].CopyrightSHA256 = "" },
		"missing license":            func(f *fixture) { f.lock.Packages[0].License = "" },
		"missing descriptor":         func(f *fixture) { f.sources.Sources[0].Descriptor = "" },
		"wrong descriptor":           func(f *fixture) { f.sources.Sources[0].Descriptor = "absent.dsc" },
		"duplicate package lock":     func(f *fixture) { f.lock.Packages = append(f.lock.Packages, f.lock.Packages[0]) },
		"duplicate source":           func(f *fixture) { f.sources.Sources = append(f.sources.Sources, f.sources.Sources[0]) },
		"duplicate file": func(f *fixture) {
			f.sources.Sources[0].Files = append(f.sources.Sources[0].Files, f.sources.Sources[0].Files[0])
		},
		"empty version":            func(f *fixture) { f.lock.Packages[0].Version = "" },
		"wrong source version":     func(f *fixture) { f.lock.Packages[0].SourceVersion = "1.2-4" },
		"traversal":                func(f *fixture) { f.sources.Sources[0].Files[0].Name = "../secret" },
		"insecure url":             func(f *fixture) { f.sources.Sources[0].Files[0].URL = "http://sources.invalid/file" },
		"unapproved main identity": func(f *fixture) { f.lock.AgeBuild.Main.Path = "example.org/other" },
		"missing module version":   func(f *fixture) { f.lock.AgeBuild.Deps[0].Version = "" },
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			mutate(&f)
			if err := validateRecords(f.lock, f.sources); err == nil {
				t.Fatal("accepted invalid lock")
			}
		})
	}
}

func TestMissingOrMalformedLockFiles(t *testing.T) {
	for _, bad := range []string{"missing", "empty", "malformed", "unknown field", "trailing"} {
		for _, target := range []string{"lock", "sources"} {
			t.Run(target+"/"+bad, func(t *testing.T) {
				f := newFixture(t)
				path := f.lockPath
				if target == "sources" {
					path = f.sourcesPath
				}
				switch bad {
				case "missing":
					if err := os.Remove(path); err != nil {
						t.Fatal(err)
					}
				case "empty":
					put(t, path, nil)
				case "malformed":
					put(t, path, []byte("{"))
				case "unknown field":
					put(t, path, []byte(`{"unexpected":true}`))
				case "trailing":
					b, _ := os.ReadFile(path)
					put(t, path, append(b, []byte("{}")...))
				}
				if err := run([]string{"verify-root", f.root, f.lockPath, f.sourcesPath}); err == nil {
					t.Fatal("accepted invalid input")
				}
			})
		}
	}
}

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestSourceDownloadsUseRecordedFixtures(t *testing.T) {
	for _, mode := range []string{"success", "unavailable", "network error", "checksum", "short size", "long size", "descriptor omission", "descriptor extra file", "descriptor wrong version", "descriptor wrong package", "descriptor missing checksums", "descriptor wrong checksum", "descriptor wrong size", "descriptor duplicate file"} {
		t.Run(mode, func(t *testing.T) {
			f := newFixture(t)
			if err := os.RemoveAll(f.cache); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(f.cache, 0755); err != nil {
				t.Fatal(err)
			}
			if strings.HasPrefix(mode, "descriptor") {
				s := &f.sources.Sources[0]
				file := &s.Files[1]
				b := string(f.bodies[file.URL])
				switch mode {
				case "descriptor omission":
					b = strings.Split(b, "Checksums-Sha256:")[0] + "Checksums-Sha256:\n"
				case "descriptor extra file":
					b += " " + strings.Repeat("0", 64) + " 10 unexpected.tar.gz\n"
				case "descriptor wrong version":
					b = strings.ReplaceAll(b, "Version: 1.2-3", "Version: 1.2-4")
				case "descriptor wrong package":
					b = strings.ReplaceAll(b, "Source: fixture", "Source: other")
				case "descriptor missing checksums":
					b = strings.ReplaceAll(b, "Checksums-Sha256:", "Checksums-Sha1:")
				case "descriptor wrong checksum":
					b = strings.ReplaceAll(b, s.Files[0].SHA256, strings.Repeat("0", 64))
				case "descriptor wrong size":
					b = strings.ReplaceAll(b, fmt.Sprintf(" %d ", s.Files[0].Size), " 1 ")
				case "descriptor duplicate file":
					b += strings.SplitAfter(b, "Checksums-Sha256:\n")[1]
				}
				f.bodies[file.URL] = []byte(b)
				file.Size = int64(len(b))
				file.SHA256 = sha256Hex([]byte(b))
			}
			client := &http.Client{Transport: transport(func(req *http.Request) (*http.Response, error) {
				body, exists := f.bodies[req.URL.String()]
				if !exists {
					return nil, fmt.Errorf("unrecorded request")
				}
				status := 200
				switch mode {
				case "unavailable":
					status = 404
				case "network error":
					return nil, fmt.Errorf("recorded connection failure")
				case "checksum":
					body = bytes.Repeat([]byte("x"), len(body))
				case "short size":
					body = body[:len(body)-1]
				case "long size":
					body = append(append([]byte{}, body...), byte('x'))
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(bytes.NewReader(body)), Header: make(http.Header)}, nil
			})}
			err := verifySources(context.Background(), f.sources, f.cache, client)
			if mode == "success" {
				if err != nil {
					t.Fatal(err)
				}
			} else if err == nil {
				t.Fatal("accepted source mismatch")
			}
		})
	}
}

func TestSourceCacheFailsClosed(t *testing.T) {
	for _, mode := range []string{"missing", "checksum", "size", "symlink"} {
		t.Run(mode, func(t *testing.T) {
			f := newFixture(t)
			file := f.sources.Sources[0].Files[0]
			path := cachePath(f.cache, file)
			switch mode {
			case "missing":
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			case "checksum":
				put(t, path, bytes.Repeat([]byte("x"), int(file.Size)))
			case "size":
				put(t, path, []byte("short"))
			case "symlink":
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(f.lockPath, path); err != nil {
					t.Fatal(err)
				}
			}
			if err := verifySources(context.Background(), f.sources, f.cache, nil); err == nil {
				t.Fatal("accepted cache mismatch")
			}
		})
	}
}

func TestMirrorIsContentAddressedAndDoesNotPublish(t *testing.T) {
	f := newFixture(t)
	out := t.TempDir()
	path, err := prepareMirror(f.lockPath, f.sourcesPath, f.cache, out, f.sources)
	if err != nil {
		t.Fatal(err)
	}
	inventory, _ := os.ReadFile(f.sourcesPath)
	if filepath.Base(path) != sha256Hex(inventory) {
		t.Fatal("mirror identity does not match inventory")
	}
	sums, err := os.ReadFile(filepath.Join(path, "SHA256SUMS"))
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range strings.Split(strings.TrimSpace(string(sums)), "\n") {
		fields := strings.SplitN(row, "  ", 2)
		if len(fields) != 2 {
			t.Fatal(row)
		}
		if err := checkedFile(filepath.Join(path, fields[1]), fields[0]); err != nil {
			t.Fatal(err)
		}
	}
	for _, source := range f.sources.Sources {
		for _, file := range source.Files {
			if err := checkedFile(filepath.Join(path, "files", file.SHA256, file.Name), file.SHA256); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := prepareMirror(f.lockPath, f.sourcesPath, f.cache, out, f.sources); err == nil {
		t.Fatal("overwrote existing mirror")
	}
	file := f.sources.Sources[0].Files[0]
	if err := os.Remove(cachePath(f.cache, file)); err != nil {
		t.Fatal(err)
	}
	if _, err := prepareMirror(f.lockPath, f.sourcesPath, f.cache, t.TempDir(), f.sources); err == nil {
		t.Fatal("prepared incomplete mirror")
	}
}

func TestImagePathCannotEscapeRoot(t *testing.T) {
	f := newFixture(t)
	for _, p := range []string{"/etc/passwd", "../secret", "usr/../secret"} {
		if _, err := rootPath(f.root, p); err == nil {
			t.Fatal("accepted unsafe path")
		}
	}
	path := filepath.Join(f.root, "usr/share/licenses/age")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(f.lockPath, path); err != nil {
		t.Fatal(err)
	}
	requireError(t, verifyRoot(f.root, f.lock, f.sources), "escapes root")
}

func TestInventoryWritesDoNotFollowSymlinks(t *testing.T) {
	for _, name := range []string{"SOURCES.tsv", "LICENSES.tsv"} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			outside := filepath.Join(t.TempDir(), "outside.tsv")
			put(t, outside, []byte("unchanged"))
			path := filepath.Join(f.root, "usr/share/licenses", name)
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(outside, path); err != nil {
				t.Fatal(err)
			}
			if err := writeInventory(f.root, f.lock, f.sources); err != nil {
				t.Fatal(err)
			}
			b, err := os.ReadFile(outside)
			if err != nil || string(b) != "unchanged" {
				t.Fatalf("modified external file: %q, %v", b, err)
			}
			info, err := os.Lstat(path)
			if err != nil || !info.Mode().IsRegular() {
				t.Fatalf("inventory is not a regular file: %v", err)
			}
			if err := verifyRoot(f.root, f.lock, f.sources); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestApprovedRecordsAreComplete(t *testing.T) {
	var lock Lock
	var sources Sources
	if err := readJSON("../../../backup-image-lock.json", &lock); err != nil {
		t.Fatal(err)
	}
	if err := readJSON("../../../backup-image-sources.lock.json", &sources); err != nil {
		t.Fatal(err)
	}
	if err := validateRecords(lock, sources); err != nil {
		t.Fatal(err)
	}
}
