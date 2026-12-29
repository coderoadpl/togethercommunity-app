package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

var sourceClient = &http.Client{
	Timeout: 10 * time.Minute,
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 || req.URL.Scheme != "https" || req.URL.User != nil {
			return fmt.Errorf("unsafe source redirect")
		}
		return nil
	},
}

func cachePath(cache string, file SourceFile) string { return filepath.Join(cache, file.SHA256) }

func verifySourceFile(cache string, file SourceFile) error {
	path := cachePath(cache, file)
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != file.Size {
		return fmt.Errorf("source size or file type mismatch: %s", file.Name)
	}
	return checkedFile(path, file.SHA256)
}

func fetchFile(ctx context.Context, cache string, file SourceFile, client *http.Client) error {
	if _, err := os.Lstat(cachePath(cache, file)); err == nil {
		return verifySourceFile(cache, file)
	} else if !os.IsNotExist(err) {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, file.URL, nil)
	if err != nil {
		return err
	}
	response, err := client.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("source unavailable: %s: HTTP %d", file.Name, response.StatusCode)
	}
	f, err := os.CreateTemp(cache, ".source-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	h := sha256.New()
	n, copyErr := io.Copy(io.MultiWriter(f, h), io.LimitReader(response.Body, file.Size+1))
	closeErr := f.Close()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	if n != file.Size || hex.EncodeToString(h.Sum(nil)) != file.SHA256 {
		return fmt.Errorf("download checksum or size mismatch: %s", file.Name)
	}
	return os.Rename(f.Name(), cachePath(cache, file))
}

func verifyDescriptor(source Source, cache string) error {
	if source.Descriptor == "" {
		return nil
	}
	files := map[string]SourceFile{}
	var descriptor SourceFile
	for _, file := range source.Files {
		if file.Name == source.Descriptor {
			descriptor = file
		} else {
			files[file.Name] = file
		}
	}
	b, err := os.ReadFile(cachePath(cache, descriptor))
	if err != nil {
		return err
	}
	scanner := bufio.NewScanner(strings.NewReader(string(b)))
	scanner.Buffer(make([]byte, 4096), 1024*1024)
	inChecksums, foundChecksums, foundName, foundVersion := false, false, false, false
	seen := map[string]bool{}
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "Source: ") {
			if foundName || strings.TrimPrefix(line, "Source: ") != source.Package {
				return fmt.Errorf("source descriptor package mismatch")
			}
			foundName = true
		}
		if strings.HasPrefix(line, "Version: ") {
			if foundVersion || strings.TrimPrefix(line, "Version: ") != source.Version {
				return fmt.Errorf("source descriptor version mismatch")
			}
			foundVersion = true
		}
		if line == "Checksums-Sha256:" {
			if foundChecksums {
				return fmt.Errorf("duplicate descriptor checksums")
			}
			foundChecksums, inChecksums = true, true
			continue
		}
		if inChecksums {
			if !strings.HasPrefix(line, " ") {
				inChecksums = false
				continue
			}
			fields := strings.Fields(line)
			if len(fields) != 3 {
				return fmt.Errorf("invalid descriptor checksum row")
			}
			size, err := strconv.ParseInt(fields[1], 10, 64)
			file, exists := files[fields[2]]
			if err != nil || !exists || seen[file.Name] || file.SHA256 != fields[0] || file.Size != size {
				return fmt.Errorf("source descriptor file set mismatch: %s", fields[2])
			}
			seen[file.Name] = true
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	if !foundChecksums || !foundName || !foundVersion || len(seen) == 0 || len(seen) != len(files) {
		return fmt.Errorf("incomplete source descriptor file set")
	}
	return nil
}

func verifySources(ctx context.Context, sources Sources, cache string, client *http.Client) error {
	for _, source := range sources.Sources {
		for _, file := range source.Files {
			if client != nil {
				if err := fetchFile(ctx, cache, file, client); err != nil {
					return fmt.Errorf("%s: %w", source.Package, err)
				}
			}
			if err := verifySourceFile(cache, file); err != nil {
				return fmt.Errorf("%s: %w", source.Package, err)
			}
		}
		if err := verifyDescriptor(source, cache); err != nil {
			return fmt.Errorf("%s: %w", source.Package, err)
		}
	}
	return nil
}
