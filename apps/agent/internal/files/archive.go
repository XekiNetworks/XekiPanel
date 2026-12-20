package files

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type pendingSymlink struct {
	path   string
	target string
}

func archiveEntryName(root, path string) (string, error) {
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return "", err
	}
	if rel == "." {
		return filepath.Base(root), nil
	}
	return filepath.Base(root) + "/" + filepath.ToSlash(rel), nil
}

func ignoreArchivePath(path string) bool {
	base := filepath.Base(path)
	return base == trashShardName || strings.HasPrefix(base, ".xekipanel-write-") || strings.HasPrefix(base, ".xekipanel-upload-")
}

func (m *Manager) Compress(rawPath, format, rawDestination string) (ArchiveResult, error) {
	return m.CompressMany([]string{rawPath}, format, rawDestination)
}

func (m *Manager) CompressMany(rawPaths []string, format, rawDestination string) (ArchiveResult, error) {
	if len(rawPaths) == 0 {
		return ArchiveResult{}, bad("invalid_params", "请选择至少一个要压缩的路径")
	}
	if len(rawPaths) > 200 {
		return ArchiveResult{}, bad("invalid_params", "单次最多压缩 200 项")
	}
	sources := make([]string, 0, len(rawPaths))
	seen := make(map[string]struct{}, len(rawPaths))
	baseNames := make(map[string]string, len(rawPaths))
	for _, raw := range rawPaths {
		source, err := m.canonicalExisting(raw)
		if err != nil {
			return ArchiveResult{}, err
		}
		if _, exists := seen[source]; exists {
			continue
		}
		base := filepath.Base(source)
		if existing, exists := baseNames[base]; exists && existing != source {
			return ArchiveResult{}, bad("invalid_params", "所选路径包含同名项: "+base)
		}
		seen[source] = struct{}{}
		baseNames[base] = source
		sources = append(sources, source)
	}
	destination, err := m.canonicalForCreate(rawDestination)
	if err != nil {
		return ArchiveResult{}, err
	}
	for _, source := range sources {
		if source == destination {
			return ArchiveResult{}, bad("invalid_params", "压缩文件不能覆盖源路径")
		}
		if destination == source || strings.HasPrefix(destination, source+string(filepath.Separator)) {
			return ArchiveResult{}, bad("invalid_params", "压缩目标不能位于源目录内部")
		}
	}
	if _, err := os.Lstat(destination); err == nil {
		return ArchiveResult{}, bad("target_exists", "目标文件已存在")
	}
	tmp, err := os.CreateTemp(filepath.Dir(destination), ".xekipanel-archive-*")
	if err != nil {
		return ArchiveResult{}, mapOSError(err, "无法创建压缩临时文件")
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	switch format {
	case "tar.gz":
		err = writeTarGzSources(tmp, sources)
	case "zip":
		err = writeZipSources(tmp, sources)
	default:
		err = bad("invalid_params", "不支持的压缩格式")
	}
	if err != nil {
		cleanup()
		return ArchiveResult{}, err
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return ArchiveResult{}, mapOSError(err, "写入压缩文件失败")
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return ArchiveResult{}, mapOSError(err, "写入压缩文件失败")
	}
	if err := os.Rename(tmpName, destination); err != nil {
		_ = os.Remove(tmpName)
		return ArchiveResult{}, mapOSError(err, "保存压缩文件失败")
	}
	info, err := os.Lstat(destination)
	if err != nil {
		return ArchiveResult{}, mapOSError(err, "读取压缩文件信息失败")
	}
	return ArchiveResult{Path: destination, Size: info.Size()}, nil
}

func walkArchiveSource(source string, visit func(path string, info os.FileInfo) error) error {
	return filepath.WalkDir(source, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return mapOSError(err, "读取源目录失败")
		}
		if ignoreArchivePath(path) {
			if entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return mapOSError(err, "读取文件信息失败")
		}
		return visit(path, info)
	})
}

func writeTarGz(out io.Writer, source string) error {
	return writeTarGzSources(out, []string{source})
}

func writeTarGzSources(out io.Writer, sources []string) error {
	gz := gzip.NewWriter(out)
	tw := tar.NewWriter(gz)
	for _, source := range sources {
		err := walkArchiveSource(source, func(path string, info os.FileInfo) error {
			name, err := archiveEntryName(source, path)
			if err != nil {
				return bad("filesystem_error", err.Error())
			}
			header, err := tar.FileInfoHeader(info, "")
			if err != nil {
				return bad("filesystem_error", err.Error())
			}
			header.Name = name
			if info.Mode()&os.ModeSymlink != 0 {
				target, err := os.Readlink(path)
				if err != nil {
					return mapOSError(err, "读取符号链接失败")
				}
				header.Linkname = target
			}
			if err := tw.WriteHeader(header); err != nil {
				return mapOSError(err, "写入压缩头失败")
			}
			if info.Mode().IsRegular() {
				file, err := os.Open(path)
				if err != nil {
					return mapOSError(err, "读取源文件失败")
				}
				_, copyErr := io.Copy(tw, file)
				_ = file.Close()
				if copyErr != nil {
					return mapOSError(copyErr, "写入压缩数据失败")
				}
			}
			return nil
		})
		if err != nil {
			_ = tw.Close()
			_ = gz.Close()
			return err
		}
	}
	if err := tw.Close(); err != nil {
		_ = gz.Close()
		return mapOSError(err, "完成压缩失败")
	}
	if err := gz.Close(); err != nil {
		return mapOSError(err, "完成压缩失败")
	}
	return nil
}

func writeZip(out io.Writer, source string) error {
	return writeZipSources(out, []string{source})
}

func writeZipSources(out io.Writer, sources []string) error {
	zw := zip.NewWriter(out)
	for _, source := range sources {
		err := walkArchiveSource(source, func(path string, info os.FileInfo) error {
			name, err := archiveEntryName(source, path)
			if err != nil {
				return bad("filesystem_error", err.Error())
			}
			header, err := zip.FileInfoHeader(info)
			if err != nil {
				return bad("filesystem_error", err.Error())
			}
			header.Name = name
			if info.IsDir() {
				header.Name += "/"
				header.Method = zip.Store
				_, err := zw.CreateHeader(header)
				return mapOSError(err, "写入压缩头失败")
			}
			header.Method = zip.Deflate
			writer, err := zw.CreateHeader(header)
			if err != nil {
				return mapOSError(err, "写入压缩头失败")
			}
			if info.Mode()&os.ModeSymlink != 0 {
				target, err := os.Readlink(path)
				if err != nil {
					return mapOSError(err, "读取符号链接失败")
				}
				_, err = io.WriteString(writer, target)
				return mapOSError(err, "写入压缩数据失败")
			}
			if info.Mode().IsRegular() {
				file, err := os.Open(path)
				if err != nil {
					return mapOSError(err, "读取源文件失败")
				}
				_, copyErr := io.Copy(writer, file)
				_ = file.Close()
				if copyErr != nil {
					return mapOSError(copyErr, "写入压缩数据失败")
				}
			}
			return nil
		})
		if err != nil {
			_ = zw.Close()
			return err
		}
	}
	if err := zw.Close(); err != nil {
		return mapOSError(err, "完成压缩失败")
	}
	return nil
}

func safeArchiveName(dest, rawName string) (string, error) {
	name := strings.ReplaceAll(rawName, "\\", "/")
	name = strings.TrimPrefix(name, "./")
	name = strings.TrimLeft(name, "/")
	if name == "" || name == "." {
		return "", nil
	}
	clean := filepath.Clean(filepath.FromSlash(name))
	if clean == "." {
		return "", nil
	}
	if filepath.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", bad("unsafe_archive", "压缩包包含越界路径")
	}
	full := filepath.Join(dest, clean)
	if full != dest && !strings.HasPrefix(full, dest+string(filepath.Separator)) {
		return "", bad("unsafe_archive", "压缩包包含越界路径")
	}
	return full, nil
}

func safeSymlinkTarget(dest, linkPath, target string) error {
	if target == "" || filepath.IsAbs(target) {
		return bad("unsafe_archive", "压缩包包含指向外部的符号链接")
	}
	resolved := filepath.Clean(filepath.Join(filepath.Dir(linkPath), target))
	if resolved != dest && !strings.HasPrefix(resolved, dest+string(filepath.Separator)) {
		return bad("unsafe_archive", "压缩包包含指向外部的符号链接")
	}
	return nil
}

func (m *Manager) Extract(rawPath, rawDestination string) (ExtractResult, error) {
	archivePath, err := m.canonicalExisting(rawPath)
	if err != nil {
		return ExtractResult{}, err
	}
	info, err := os.Lstat(archivePath)
	if err != nil {
		return ExtractResult{}, mapOSError(err, "压缩包不存在")
	}
	if !info.Mode().IsRegular() {
		return ExtractResult{}, bad("not_regular", "仅支持解压普通文件")
	}
	destination, err := m.canonicalForCreate(rawDestination)
	if err != nil {
		return ExtractResult{}, err
	}
	if _, statErr := os.Lstat(destination); statErr == nil {
		return ExtractResult{}, bad("target_exists", "解压目标已存在")
	} else if !os.IsNotExist(statErr) {
		return ExtractResult{}, mapOSError(statErr, "无法访问解压目标")
	}
	lower := strings.ToLower(archivePath)
	isZip := strings.HasSuffix(lower, ".zip")
	isTarGz := strings.HasSuffix(lower, ".tar.gz") || strings.HasSuffix(lower, ".tgz")
	if !isZip && !isTarGz {
		return ExtractResult{}, bad("invalid_params", "仅支持 .tar.gz / .tgz / .zip 压缩包")
	}
	if err := os.Mkdir(destination, 0o755); err != nil {
		return ExtractResult{}, mapOSError(err, "无法创建解压目录")
	}
	var count int
	if isZip {
		count, err = extractZip(archivePath, destination)
	} else {
		count, err = extractTarGz(archivePath, destination)
	}
	if err != nil {
		_ = os.RemoveAll(destination)
		return ExtractResult{}, err
	}
	return ExtractResult{Path: destination, Entries: count}, nil
}

func extractTarGz(archivePath, dest string) (int, error) {
	file, err := os.Open(archivePath)
	if err != nil {
		return 0, mapOSError(err, "打开压缩包失败")
	}
	defer file.Close()
	gz, err := gzip.NewReader(file)
	if err != nil {
		return 0, bad("invalid_archive", "gzip 压缩包无效")
	}
	defer gz.Close()
	reader := tar.NewReader(gz)
	var symlinks []pendingSymlink
	count := 0
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return 0, bad("invalid_archive", "tar 压缩包损坏")
		}
		full, err := safeArchiveName(dest, header.Name)
		if err != nil {
			return 0, err
		}
		if full == "" {
			continue
		}
		mode := os.FileMode(header.Mode).Perm()
		switch header.Typeflag {
		case tar.TypeDir:
			if mode == 0 {
				mode = 0o755
			}
			if err := os.MkdirAll(full, mode); err != nil {
				return 0, mapOSError(err, "创建目录失败")
			}
			count++
		case tar.TypeReg, tar.TypeRegA:
			if mode == 0 {
				mode = 0o644
			}
			if err := extractRegular(full, mode, reader); err != nil {
				return 0, err
			}
			count++
		case tar.TypeSymlink:
			if err := safeSymlinkTarget(dest, full, header.Linkname); err != nil {
				return 0, err
			}
			symlinks = append(symlinks, pendingSymlink{path: full, target: header.Linkname})
			count++
		case tar.TypeXHeader, tar.TypeXGlobalHeader, tar.TypeGNULongName, tar.TypeGNULongLink:
			continue
		default:
			return 0, bad("unsupported_archive_entry", "压缩包包含不支持的条目类型")
		}
	}
	for _, link := range symlinks {
		if err := createArchiveSymlink(link.path, link.target); err != nil {
			return 0, err
		}
	}
	return count, nil
}

func extractZip(archivePath, dest string) (int, error) {
	reader, err := zip.OpenReader(archivePath)
	if err != nil {
		return 0, bad("invalid_archive", "zip 压缩包无效")
	}
	defer reader.Close()
	var symlinks []pendingSymlink
	count := 0
	for _, entry := range reader.File {
		full, err := safeArchiveName(dest, entry.Name)
		if err != nil {
			return 0, err
		}
		if full == "" {
			continue
		}
		mode := entry.Mode()
		if mode.IsDir() || strings.HasSuffix(entry.Name, "/") {
			perm := mode.Perm()
			if perm == 0 {
				perm = 0o755
			}
			if err := os.MkdirAll(full, perm); err != nil {
				return 0, mapOSError(err, "创建目录失败")
			}
			count++
			continue
		}
		source, err := entry.Open()
		if err != nil {
			return 0, bad("invalid_archive", "无法读取压缩条目")
		}
		if mode&os.ModeSymlink != 0 {
			rawTarget, readErr := io.ReadAll(io.LimitReader(source, 4097))
			_ = source.Close()
			if readErr != nil || len(rawTarget) > 4096 {
				return 0, bad("invalid_archive", "符号链接条目无效")
			}
			target := string(rawTarget)
			if err := safeSymlinkTarget(dest, full, target); err != nil {
				return 0, err
			}
			symlinks = append(symlinks, pendingSymlink{path: full, target: target})
			count++
			continue
		}
		perm := mode.Perm()
		if perm == 0 {
			perm = 0o644
		}
		err = extractRegular(full, perm, source)
		_ = source.Close()
		if err != nil {
			return 0, err
		}
		count++
	}
	for _, link := range symlinks {
		if err := createArchiveSymlink(link.path, link.target); err != nil {
			return 0, err
		}
	}
	return count, nil
}

func extractRegular(path string, mode os.FileMode, reader io.Reader) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return mapOSError(err, "创建目录失败")
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return mapOSError(err, "创建文件失败")
	}
	_, copyErr := io.Copy(file, reader)
	closeErr := file.Close()
	if copyErr != nil {
		return mapOSError(copyErr, "解压文件失败")
	}
	if closeErr != nil {
		return mapOSError(closeErr, "写入文件失败")
	}
	_ = os.Chmod(path, mode)
	return nil
}

func createArchiveSymlink(path, target string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return mapOSError(err, "创建目录失败")
	}
	if _, err := os.Lstat(path); err == nil {
		return bad("already_exists", "目标路径已存在")
	}
	if err := os.Symlink(target, path); err != nil {
		return mapOSError(err, "创建符号链接失败")
	}
	return nil
}
