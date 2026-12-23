package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strings"
)

type Package struct {
	Name            string `json:"name"`
	Version         string `json:"version"`
	Source          string `json:"source"`
	SourceVersion   string `json:"sourceVersion"`
	CopyrightSHA256 string `json:"copyrightSha256"`
	License         string `json:"license"`
}

type Artifact struct {
	Name            string `json:"name"`
	Version         string `json:"version"`
	Source          string `json:"source"`
	SourceVersion   string `json:"sourceVersion"`
	Path            string `json:"path"`
	SHA256          string `json:"sha256"`
	CopyrightPath   string `json:"copyrightPath"`
	CopyrightSHA256 string `json:"copyrightSha256"`
	License         string `json:"license"`
}

type Lock struct {
	Schema           int              `json:"schema"`
	Platform         string           `json:"platform"`
	Packages         []Package        `json:"packages"`
	Artifacts        []Artifact       `json:"artifacts"`
	AgeBuild         *debug.BuildInfo `json:"ageBuild"`
	AgeNoticesSHA256 string           `json:"ageNoticesSha256"`
}

type SourceFile struct {
	Name   string `json:"name"`
	URL    string `json:"url"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

type Source struct {
	Package    string       `json:"package"`
	Version    string       `json:"version"`
	URL        string       `json:"url"`
	Descriptor string       `json:"descriptor,omitempty"`
	Files      []SourceFile `json:"files"`
}

type Sources struct {
	Schema  int      `json:"schema"`
	Sources []Source `json:"sources"`
}

var identifier = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9.+_:/~\-]*$`)
var filename = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9.+_~\-]*$`)
var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

func readJSON(path string, target any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(target); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return fmt.Errorf("trailing JSON in %s", path)
	}
	return nil
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func checkedFile(path, hash string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() == 0 {
		return fmt.Errorf("missing or empty regular file: %s", path)
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	if hex.EncodeToString(h.Sum(nil)) != hash {
		return fmt.Errorf("checksum mismatch: %s", path)
	}
	return nil
}

func rootPath(root, path string) (string, error) {
	if filepath.IsAbs(path) || filepath.Clean(path) != path || strings.HasPrefix(path, "../") || path == "." {
		return "", fmt.Errorf("unsafe image path: %s", path)
	}
	base, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	base, err = filepath.EvalSymlinks(base)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(filepath.Join(base, path))
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(base, resolved)
	if err != nil || rel == ".." || strings.HasPrefix(rel, "../") {
		return "", fmt.Errorf("image path escapes root: %s", path)
	}
	return resolved, nil
}

func validURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == "" && u.RawQuery == ""
}

func sourceKey(name, version string) string { return name + "\t" + version }

func validateRecords(lock Lock, sources Sources) error {
	if lock.Schema != 1 || lock.Platform != "linux/amd64" || len(lock.Packages) == 0 || len(lock.Artifacts) != 2 || lock.AgeBuild == nil || !digestPattern.MatchString(lock.AgeNoticesSHA256) {
		return fmt.Errorf("missing or unsupported package/build lock")
	}
	if sources.Schema != 1 || len(sources.Sources) == 0 {
		return fmt.Errorf("missing source lock")
	}
	sourceMap := map[string]Source{}
	for _, source := range sources.Sources {
		key := sourceKey(source.Package, source.Version)
		if (source.Package != "Go standard library" && !identifier.MatchString(source.Package)) || !identifier.MatchString(source.Version) || !validURL(source.URL) || len(source.Files) == 0 {
			return fmt.Errorf("invalid source record: %s", key)
		}
		if _, exists := sourceMap[key]; exists {
			return fmt.Errorf("duplicate source: %s", key)
		}
		files := map[string]bool{}
		for _, file := range source.Files {
			if !filename.MatchString(file.Name) || !validURL(file.URL) || file.Size <= 0 || !digestPattern.MatchString(file.SHA256) || files[file.Name] {
				return fmt.Errorf("invalid or duplicate source file: %s", file.Name)
			}
			files[file.Name] = true
		}
		if source.Descriptor != "" && (!files[source.Descriptor] || !strings.HasSuffix(source.Descriptor, ".dsc")) {
			return fmt.Errorf("missing source descriptor: %s", key)
		}
		sourceMap[key] = source
	}
	used := map[string]bool{}
	requireSource := func(name, version string) error {
		key := sourceKey(name, version)
		if _, exists := sourceMap[key]; !exists {
			return fmt.Errorf("missing source record: %s", key)
		}
		used[key] = true
		return nil
	}
	names := map[string]bool{}
	for _, p := range lock.Packages {
		if !filename.MatchString(p.Name) || !identifier.MatchString(p.Version) || !digestPattern.MatchString(p.CopyrightSHA256) || strings.TrimSpace(p.License) == "" || names[p.Name] {
			return fmt.Errorf("invalid or duplicate package lock: %s", p.Name)
		}
		names[p.Name] = true
		if err := requireSource(p.Source, p.SourceVersion); err != nil {
			return err
		}
		if sourceMap[sourceKey(p.Source, p.SourceVersion)].Descriptor == "" {
			return fmt.Errorf("Debian source requires a descriptor: %s", p.Name)
		}
	}
	artifactNames := map[string]bool{}
	for _, a := range lock.Artifacts {
		if (a.Name != "age" && a.Name != "node") || artifactNames[a.Name] || !identifier.MatchString(a.Version) || a.Path != "usr/local/bin/"+a.Name || a.CopyrightPath != "usr/share/licenses/"+a.Name || !digestPattern.MatchString(a.SHA256) || !digestPattern.MatchString(a.CopyrightSHA256) || strings.TrimSpace(a.License) == "" {
			return fmt.Errorf("invalid artifact lock: %s", a.Name)
		}
		artifactNames[a.Name] = true
		if err := requireSource(a.Source, a.SourceVersion); err != nil {
			return err
		}
	}
	build := lock.AgeBuild
	if build.Path != "filippo.io/age/cmd/age" || build.Main.Path != "filippo.io/age" || build.Main.Version == "" || build.Main.Replace != nil || build.GoVersion == "" || len(build.Deps) == 0 || len(build.Settings) == 0 {
		return fmt.Errorf("missing approved age module metadata")
	}
	for _, a := range lock.Artifacts {
		if a.Name == "age" && (a.Source != build.Main.Path || a.SourceVersion != build.Main.Version || a.Version != build.Main.Version) {
			return fmt.Errorf("age source/build version mismatch")
		}
	}
	if err := requireSource("Go standard library", build.GoVersion); err != nil {
		return err
	}
	modules := map[string]bool{}
	for _, dep := range build.Deps {
		if dep == nil || dep.Replace != nil || dep.Path == "" || dep.Version == "" || dep.Sum == "" || modules[dep.Path] {
			return fmt.Errorf("invalid approved dependency metadata")
		}
		modules[dep.Path] = true
		if err := requireSource(dep.Path, dep.Version); err != nil {
			return err
		}
	}
	if len(used) != len(sourceMap) {
		return fmt.Errorf("unreferenced source record")
	}
	return nil
}
