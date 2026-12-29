package main

import (
	"debug/buildinfo"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
)

func packageRows(lock Lock) string {
	rows := []string{}
	for _, p := range lock.Packages {
		rows = append(rows, strings.Join([]string{p.Name, p.Version, p.Source, p.SourceVersion}, "\t"))
	}
	sort.Strings(rows)
	return strings.Join(rows, "\n") + "\n"
}

func licenseRows(lock Lock) string {
	rows := []string{}
	for _, p := range lock.Packages {
		rows = append(rows, p.Name+"\t"+p.License+"\t"+p.CopyrightSHA256)
	}
	for _, a := range lock.Artifacts {
		rows = append(rows, a.Name+"\t"+a.License+"\t"+a.CopyrightSHA256)
	}
	sort.Strings(rows)
	return strings.Join(rows, "\n") + "\n"
}

func sourceRows(lock Lock, sources Sources) string {
	urls := map[string]string{}
	for _, source := range sources.Sources {
		urls[sourceKey(source.Package, source.Version)] = source.URL
	}
	rows := []string{}
	add := func(name, source, version string) {
		rows = append(rows, strings.Join([]string{name, source, version, urls[sourceKey(source, version)]}, "\t"))
	}
	for _, p := range lock.Packages {
		add(p.Name, p.Source, p.SourceVersion)
	}
	for _, a := range lock.Artifacts {
		add(a.Name, a.Source, a.SourceVersion)
	}
	add("Go standard library", "Go standard library", lock.AgeBuild.GoVersion)
	for _, dep := range lock.AgeBuild.Deps {
		add(dep.Path, dep.Path, dep.Version)
	}
	sort.Strings(rows)
	return strings.Join(rows, "\n") + "\n"
}

func matchText(root, path, expected string) error {
	p, err := rootPath(root, path)
	if err != nil {
		return err
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return err
	}
	if string(b) != expected {
		return fmt.Errorf("inventory mismatch: %s", path)
	}
	return nil
}

func verifyPackages(root string, lock Lock) error {
	if err := matchText(root, "usr/share/licenses/PACKAGES.tsv", packageRows(lock)); err != nil {
		return err
	}
	for _, p := range lock.Packages {
		path, err := rootPath(root, "usr/share/licenses/"+p.Name)
		if err != nil {
			return err
		}
		if err := checkedFile(path, p.CopyrightSHA256); err != nil {
			return err
		}
	}
	return nil
}

func verifyAge(root string, lock Lock) error {
	path, err := rootPath(root, "usr/local/bin/age")
	if err != nil {
		return err
	}
	actual, err := buildinfo.ReadFile(path)
	if err != nil {
		return fmt.Errorf("absent or invalid age build metadata: %w", err)
	}
	if !reflect.DeepEqual(actual, lock.AgeBuild) {
		return fmt.Errorf("unapproved age build metadata")
	}
	if !digestPattern.MatchString(lock.AgeNoticesSHA256) {
		return fmt.Errorf("missing age notices lock")
	}
	path, err = rootPath(root, "usr/share/licenses/age-go-modules")
	if err != nil {
		return err
	}
	return checkedFile(path, lock.AgeNoticesSHA256)
}

func verifyRoot(root string, lock Lock, sources Sources) error {
	if err := validateRecords(lock, sources); err != nil {
		return err
	}
	if err := verifyPackages(root, lock); err != nil {
		return err
	}
	if err := verifyAge(root, lock); err != nil {
		return err
	}
	for _, a := range lock.Artifacts {
		for path, hash := range map[string]string{a.Path: a.SHA256, a.CopyrightPath: a.CopyrightSHA256} {
			p, err := rootPath(root, path)
			if err != nil {
				return err
			}
			if err := checkedFile(p, hash); err != nil {
				return err
			}
		}
	}
	if err := matchText(root, "usr/share/licenses/SOURCES.tsv", sourceRows(lock, sources)); err != nil {
		return err
	}
	return matchText(root, "usr/share/licenses/LICENSES.tsv", licenseRows(lock))
}

func writeInventory(root string, lock Lock, sources Sources) error {
	if err := validateRecords(lock, sources); err != nil {
		return err
	}
	if err := verifyPackages(root, lock); err != nil {
		return err
	}
	dir, err := rootPath(root, "usr/share/licenses")
	if err != nil {
		return err
	}
	for name, text := range map[string]string{"SOURCES.tsv": sourceRows(lock, sources), "LICENSES.tsv": licenseRows(lock)} {
		if err := writeInventoryFile(dir, name, text); err != nil {
			return err
		}
	}
	return nil
}

func writeInventoryFile(dir, name, text string) error {
	f, err := os.CreateTemp(dir, ".inventory-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.WriteString(text)
	closeErr := f.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	if err := os.Chmod(f.Name(), 0444); err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, name))
}
