import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const STATIC_DIR = path.join(process.cwd(), ".next", "static");
const COMPRESSIBLE = new Set([".js", ".css", ".svg", ".json", ".txt", ".map"]);
// Below this size compression headers cost more than they save.
const MIN_BYTES = 1024;

const walk = async (dir: string): Promise<string[]> => {
	const entries = await fs.readdir(dir, { withFileTypes: true });
	const files = await Promise.all(
		entries.map((entry) => {
			const full = path.join(dir, entry.name);
			return entry.isDirectory() ? walk(full) : Promise.resolve([full]);
		}),
	);
	return files.flat();
};

const compressFile = async (file: string) => {
	const source = await fs.readFile(file);
	if (source.length < MIN_BYTES) return 0;
	const [br, gz] = await Promise.all([
		brotli(source, {
			params: {
				[zlib.constants.BROTLI_PARAM_QUALITY]:
					zlib.constants.BROTLI_MAX_QUALITY,
				[zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
				[zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
			},
		}),
		gzip(source, { level: zlib.constants.Z_BEST_COMPRESSION }),
	]);
	// Only keep siblings that actually save bytes.
	const writes: Promise<void>[] = [];
	if (br.length < source.length) writes.push(fs.writeFile(`${file}.br`, br));
	if (gz.length < source.length) writes.push(fs.writeFile(`${file}.gz`, gz));
	await Promise.all(writes);
	return writes.length;
};

(async () => {
	const files = (await walk(STATIC_DIR)).filter(
		(file) =>
			COMPRESSIBLE.has(path.extname(file)) &&
			!file.endsWith(".br") &&
			!file.endsWith(".gz"),
	);
	let compressed = 0;
	// Bounded parallelism keeps memory flat on large builds.
	const CONCURRENCY = 8;
	for (let i = 0; i < files.length; i += CONCURRENCY) {
		const batch = files.slice(i, i + CONCURRENCY);
		const results = await Promise.all(batch.map(compressFile));
		compressed += results.filter(Boolean).length;
	}
	console.log(`Precompressed ${compressed}/${files.length} static assets`);
})();
