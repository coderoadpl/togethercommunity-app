package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

func prepareMirror(lockPath, sourcesPath, cache, out string, sources Sources) (string, error) {
	if err := verifySources(context.Background(), sources, cache, nil); err != nil {
		return "", err
	}
	inventory, err := os.ReadFile(sourcesPath)
	if err != nil {
		return "", err
	}
	id := sha256Hex(inventory)
	if err := os.MkdirAll(out, 0755); err != nil {
		return "", err
	}
	dest := filepath.Join(out, id)
	if err := os.Mkdir(dest, 0755); err != nil {
		return "", err
	}
	sums := []string{}
	for _, source := range sources.Sources {
		for _, file := range source.Files {
			rel := filepath.Join("files", file.SHA256, file.Name)
			path := filepath.Join(dest, rel)
			if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
				return "", err
			}
			if _, err := os.Stat(path); os.IsNotExist(err) {
				if err := copyFile(cachePath(cache, file), path); err != nil {
					return "", err
				}
				if err := checkedFile(path, file.SHA256); err != nil {
					return "", err
				}
				sums = append(sums, file.SHA256+"  "+filepath.ToSlash(rel))
			} else if err != nil {
				return "", err
			}
		}
	}
	for name, path := range map[string]string{"inventory.json": sourcesPath, "image-lock.json": lockPath} {
		b, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		if err := os.WriteFile(filepath.Join(dest, name), b, 0444); err != nil {
			return "", err
		}
		sums = append(sums, sha256Hex(b)+"  "+name)
	}
	sort.Strings(sums)
	if err := os.WriteFile(filepath.Join(dest, "SHA256SUMS"), []byte(strings.Join(sums, "\n")+"\n"), 0444); err != nil {
		return "", err
	}
	return dest, nil
}

func copyFile(from, to string) error {
	src, err := os.Open(from)
	if err != nil {
		return err
	}
	defer src.Close()
	dest, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0444)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(dest, src)
	closeErr := dest.Close()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return fmt.Errorf("mirror copy: %w", closeErr)
	}
	return nil
}
