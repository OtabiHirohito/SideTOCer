using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace SideTOCer
{
    /// <summary>
    /// 出力HTMLへのMarkdown原本の埋め込み（gzip+Base64）と、
    /// HTMLからのMarkdown・埋め込み画像の復元を行います。
    /// </summary>
    internal static class MarkdownSourceCodec
    {
        /// <summary>出力HTML内にMarkdown原本を格納するscript要素のID</summary>
        public const string SourceElementId = "sidetocer-source";

        /// <summary>画像の元パスを保持するimg要素の属性名</summary>
        public const string ImageSourceAttribute = "data-sidetocer-src";

        /// <summary>
        /// Markdownをgzip圧縮し、Base64文字列に変換します。
        /// </summary>
        public static string Compress(string markdown)
        {
            var bytes = Encoding.UTF8.GetBytes(markdown);
            using var output = new MemoryStream();
            using (var gzip = new GZipStream(output, CompressionLevel.Optimal, leaveOpen: true))
            {
                gzip.Write(bytes, 0, bytes.Length);
            }
            return Convert.ToBase64String(output.ToArray());
        }

        /// <summary>
        /// Base64文字列をgzip展開してMarkdownに戻します。失敗時はnullを返します。
        /// </summary>
        public static string? Decompress(string base64)
        {
            try
            {
                var bytes = Convert.FromBase64String(base64);
                using var input = new MemoryStream(bytes);
                using var gzip = new GZipStream(input, CompressionMode.Decompress);
                using var reader = new StreamReader(gzip, Encoding.UTF8);
                return reader.ReadToEnd();
            }
            catch
            {
                return null;
            }
        }

        /// <summary>
        /// SideTOCerが出力したHTMLから、埋め込まれたMarkdownを取り出します。
        /// 埋め込みがない、または壊れている場合はnullを返します。
        /// </summary>
        public static string? ExtractMarkdown(string html)
        {
            var match = Regex.Match(
                html,
                $@"<script[^>]*\bid\s*=\s*[""']{SourceElementId}[""'][^>]*>(?<data>[A-Za-z0-9+/=\s]+)</script>",
                RegexOptions.IgnoreCase);
            if (!match.Success) return null;

            var data = Regex.Replace(match.Groups["data"].Value, @"\s+", "");
            return data.Length == 0 ? null : Decompress(data);
        }

        /// <summary>
        /// HTML内に保存可能なBase64画像（元パス付き）が何件あるかを数えます。
        /// </summary>
        public static int CountEmbeddedImages(string html)
        {
            var count = 0;
            foreach (Match imgMatch in Regex.Matches(html, "<img\\b[^>]*>", RegexOptions.IgnoreCase))
            {
                var tag = imgMatch.Value;
                if (string.IsNullOrWhiteSpace(GetAttribute(tag, ImageSourceAttribute))) continue;

                var dataUri = GetAttribute(tag, "src");
                if (dataUri != null && dataUri.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
                {
                    count++;
                }
            }
            return count;
        }

        /// <summary>
        /// HTML内のBase64画像を、元の相対パス（または退避用フォルダ）へ書き出します。
        /// 既存ファイルは上書きしません。元のパスがそのまま使えない画像は、
        /// Markdown側の参照も書き出し先へ置き換えます。
        /// </summary>
        public static ImageExtractionResult ExtractImages(string html, string htmlPath, string markdown)
        {
            var result = new ImageExtractionResult { Markdown = markdown };
            var baseDir = Path.GetDirectoryName(Path.GetFullPath(htmlPath)) ?? string.Empty;
            var fallbackDirName = Path.GetFileNameWithoutExtension(htmlPath) + ".files";
            var replacements = new Dictionary<string, string>(StringComparer.Ordinal);
            var usedFallbackPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (Match imgMatch in Regex.Matches(html, "<img\\b[^>]*>", RegexOptions.IgnoreCase))
            {
                var tag = imgMatch.Value;
                var originalSrc = GetAttribute(tag, ImageSourceAttribute);
                if (string.IsNullOrWhiteSpace(originalSrc)) continue;

                var dataUri = GetAttribute(tag, "src");
                if (dataUri == null || !dataUri.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) continue;

                if (!TryDecodeDataUri(dataUri, out var bytes, out var detectedExtension))
                {
                    result.Failures.Add(originalSrc);
                    continue;
                }

                // HTMLの保存場所からの相対パスとして安全に再現できるか
                var relativePath = GetSafeRelativePath(baseDir, originalSrc);
                var needsRewrite = relativePath == null;
                if (needsRewrite)
                {
                    relativePath = BuildFallbackPath(
                        baseDir, fallbackDirName, originalSrc, detectedExtension, bytes, usedFallbackPaths);
                    if (relativePath == null)
                    {
                        result.Failures.Add(originalSrc);
                        continue;
                    }

                    if (!replacements.ContainsKey(originalSrc))
                    {
                        replacements[originalSrc] = ToMarkdownPath(relativePath);
                    }
                }

                var targetPath = Path.GetFullPath(Path.Combine(baseDir, relativePath!));
                if (File.Exists(targetPath))
                {
                    // 受信側の既存ファイルを守るため上書きしない
                    result.Skipped++;
                    continue;
                }

                try
                {
                    var targetDir = Path.GetDirectoryName(targetPath);
                    if (!string.IsNullOrEmpty(targetDir))
                    {
                        Directory.CreateDirectory(targetDir);
                    }
                    File.WriteAllBytes(targetPath, bytes);
                    result.Saved++;
                }
                catch
                {
                    result.Failures.Add(originalSrc);
                }
            }

            foreach (var replacement in replacements)
            {
                result.Markdown = result.Markdown.Replace(replacement.Key, replacement.Value);
            }

            return result;
        }

        private static string? GetAttribute(string tag, string name)
        {
            var match = Regex.Match(
                tag,
                $@"(?<![\w-]){Regex.Escape(name)}\s*=\s*(?:""(?<value>[^""]*)""|'(?<value>[^']*)')",
                RegexOptions.IgnoreCase);
            return match.Success ? System.Net.WebUtility.HtmlDecode(match.Groups["value"].Value) : null;
        }

        private static bool TryDecodeDataUri(string dataUri, out byte[] bytes, out string extension)
        {
            bytes = Array.Empty<byte>();
            extension = ".png";

            var match = Regex.Match(
                dataUri,
                @"^data:(?<mime>[^;,]*)(?:;[^,]*)?;base64,(?<data>.+)$",
                RegexOptions.IgnoreCase | RegexOptions.Singleline);
            if (!match.Success) return false;

            try
            {
                var raw = Regex.Replace(match.Groups["data"].Value, @"\s+", "");
                bytes = Convert.FromBase64String(raw);
            }
            catch
            {
                return false;
            }

            extension = GetExtensionForMime(match.Groups["mime"].Value);
            return true;
        }

        private static string GetExtensionForMime(string mime)
        {
            return mime.ToLowerInvariant() switch
            {
                "image/png" => ".png",
                "image/jpeg" or "image/jpg" => ".jpg",
                "image/gif" => ".gif",
                "image/webp" => ".webp",
                "image/svg+xml" => ".svg",
                "image/bmp" => ".bmp",
                "image/avif" => ".avif",
                "image/x-icon" or "image/vnd.microsoft.icon" => ".ico",
                _ => ".png"
            };
        }

        /// <summary>
        /// HTMLの保存先からの相対パスとして安全な場合のみ、元パスを返します。
        /// 絶対パスや親フォルダへ出るパスはnullを返します。
        /// </summary>
        private static string? GetSafeRelativePath(string baseDir, string src)
        {
            var pathPart = StripQueryAndFragment(src);
            if (string.IsNullOrWhiteSpace(pathPart)) return null;

            try { pathPart = Uri.UnescapeDataString(pathPart); } catch { /* そのまま使う */ }
            pathPart = pathPart
                .Replace('/', Path.DirectorySeparatorChar)
                .Replace('\\', Path.DirectorySeparatorChar);

            if (Path.IsPathRooted(pathPart)) return null;

            string fullPath;
            try
            {
                fullPath = Path.GetFullPath(Path.Combine(baseDir, pathPart));
            }
            catch
            {
                return null;
            }

            var relative = Path.GetRelativePath(baseDir, fullPath);
            if (relative == "." || relative.StartsWith("..", StringComparison.Ordinal) || Path.IsPathRooted(relative))
            {
                return null;
            }
            return relative;
        }

        /// <summary>
        /// 元パスをそのまま使えない画像を、HTML名.files フォルダへ一意な名前で保存するパスを作ります。
        /// 同じ内容のファイルが既にあればそれを再利用します。
        /// </summary>
        private static string? BuildFallbackPath(
            string baseDir,
            string fallbackDirName,
            string originalSrc,
            string detectedExtension,
            byte[] bytes,
            HashSet<string> usedPaths)
        {
            var name = SanitizeFileName(Path.GetFileName(StripQueryAndFragment(originalSrc)));
            if (string.IsNullOrWhiteSpace(name)) name = "image";
            if (string.IsNullOrEmpty(Path.GetExtension(name))) name += detectedExtension;

            var stem = Path.GetFileNameWithoutExtension(name);
            var extension = Path.GetExtension(name);
            var index = 2;
            var candidate = Path.Combine(fallbackDirName, name);

            while (true)
            {
                if (usedPaths.Contains(candidate))
                {
                    candidate = Path.Combine(fallbackDirName, $"{stem}_{index++}{extension}");
                    continue;
                }

                var fullPath = Path.Combine(baseDir, candidate);
                if (File.Exists(fullPath) && !FileContentEquals(fullPath, bytes))
                {
                    candidate = Path.Combine(fallbackDirName, $"{stem}_{index++}{extension}");
                    continue;
                }

                usedPaths.Add(candidate);
                return candidate;
            }
        }

        private static bool FileContentEquals(string path, byte[] bytes)
        {
            try
            {
                return new FileInfo(path).Length == bytes.Length
                    && File.ReadAllBytes(path).AsSpan().SequenceEqual(bytes);
            }
            catch
            {
                return false;
            }
        }

        private static string StripQueryAndFragment(string src)
        {
            return src.Split('#')[0].Split('?')[0].Trim();
        }

        private static string SanitizeFileName(string name)
        {
            foreach (var invalid in Path.GetInvalidFileNameChars())
            {
                name = name.Replace(invalid, '_');
            }
            return name.Trim();
        }

        private static string ToMarkdownPath(string relativePath)
        {
            var parts = relativePath.Split(
                new[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar },
                StringSplitOptions.RemoveEmptyEntries);
            return string.Join("/", parts.Select(Uri.EscapeDataString));
        }
    }

    /// <summary>
    /// HTMLからの画像抽出結果。
    /// </summary>
    internal sealed class ImageExtractionResult
    {
        /// <summary>画像パスを補正したMarkdown</summary>
        public string Markdown { get; set; } = string.Empty;

        /// <summary>新規に書き出した画像数</summary>
        public int Saved { get; set; }

        /// <summary>既存ファイルのためスキップした画像数</summary>
        public int Skipped { get; set; }

        /// <summary>書き出しに失敗した画像の元パス</summary>
        public List<string> Failures { get; } = new();
    }
}
