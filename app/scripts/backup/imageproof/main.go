package main

import (
	"context"
	"fmt"
	"os"
)

func run(args []string) error {
	if len(args) < 4 {
		return fmt.Errorf("usage: imageproof {inventory|verify-root|fetch-sources|check-sources} ROOT LOCK SOURCES [CACHE]; imageproof prepare-mirror LOCK SOURCES CACHE OUTPUT")
	}
	command := args[0]
	lockPath, sourcesPath := args[2], args[3]
	if command == "prepare-mirror" {
		if len(args) != 5 {
			return fmt.Errorf("prepare-mirror requires LOCK SOURCES CACHE OUTPUT")
		}
		lockPath, sourcesPath = args[1], args[2]
	}
	var lock Lock
	var sources Sources
	if err := readJSON(lockPath, &lock); err != nil {
		return err
	}
	if err := readJSON(sourcesPath, &sources); err != nil {
		return err
	}
	if err := validateRecords(lock, sources); err != nil {
		return err
	}
	switch command {
	case "inventory":
		if len(args) != 4 {
			return fmt.Errorf("inventory requires ROOT LOCK SOURCES")
		}
		return writeInventory(args[1], lock, sources)
	case "verify-root":
		if len(args) != 4 {
			return fmt.Errorf("verify-root requires ROOT LOCK SOURCES")
		}
		return verifyRoot(args[1], lock, sources)
	case "fetch-sources", "check-sources":
		if len(args) != 5 {
			return fmt.Errorf("source check requires ROOT LOCK SOURCES CACHE")
		}
		if err := verifyRoot(args[1], lock, sources); err != nil {
			return err
		}
		if err := os.MkdirAll(args[4], 0755); err != nil {
			return err
		}
		if command == "fetch-sources" {
			return verifySources(context.Background(), sources, args[4], sourceClient)
		}
		return verifySources(context.Background(), sources, args[4], nil)
	case "prepare-mirror":
		path, err := prepareMirror(lockPath, sourcesPath, args[3], args[4], sources)
		if err == nil {
			fmt.Println(path)
		}
		return err
	default:
		return fmt.Errorf("unknown image proof command: %s", command)
	}
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
