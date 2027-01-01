/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import sql from 'node:sqlite';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { URI } from '../../../../util/vs/base/common/uri';
import { Range } from '../../../../util/vs/editor/common/core/range';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { FileChunkWithEmbedding } from '../../../chunking/common/chunk';
import { Embedding, EmbeddingType } from '../../../embeddings/common/embeddingsComputer';
import { createPlatformServices, TestingServiceCollection } from '../../../test/node/services';
import { FileRepresentation, IWorkspaceFileIndex } from '../../node/workspaceFileIndex';
import { createWorkspaceChunkAndEmbeddingCache, IWorkspaceChunkAndEmbeddingCache } from '../../node/workspaceChunkAndEmbeddingCache';

class TestFileRepresentation extends FileRepresentation {
	constructor(uri: URI, private readonly _stats = { size: 10, mtime: 20 }) {
		super(uri);
	}

	isDirty(): boolean {
		return false;
	}

	async getText(): Promise<string> {
		return 'test file content';
	}

	protected async getStats(): Promise<{ size: number; mtime: number }> {
		return this._stats;
	}
}

class MockWorkspaceFileIndex implements IWorkspaceFileIndex {
	declare readonly _serviceBrand: undefined;

	readonly onDidCreateFiles = () => ({ dispose: () => { } });
	readonly onDidChangeFiles = () => ({ dispose: () => { } });
	readonly onDidDeleteFiles = () => ({ dispose: () => { } });

	get fileCount(): number {
		return 0;
	}

	async initialize(): Promise<void> { }
	values(): Iterable<FileRepresentation> { return []; }
	get(_resource: URI): FileRepresentation | undefined { return undefined; }
	async tryLoad(_file: URI): Promise<FileRepresentation | undefined> { return undefined; }
	async tryRead(_file: URI): Promise<string | undefined> { return undefined; }
	async shouldIndexWorkspaceFile(_resource: URI, _token: CancellationToken): Promise<boolean> { return true; }
	dispose(): void { }
}

function makeEmbedding(type: EmbeddingType, length: number, value = 0.5): Embedding {
	return { type, value: Array.from({ length }, () => value) };
}

function makeChunk(file: URI, text: string, embedding: Embedding): FileChunkWithEmbedding {
	return {
		chunk: {
			text,
			rawText: text,
			file,
			range: new Range(1, 1, 2, 1),
		},
		embedding,
		chunkHash: `hash-${text}`,
	};
}

/** Lets the cache's fire-and-forget persistence chain settle. */
async function flushAsyncWork(): Promise<void> {
	await new Promise<void>(resolve => setTimeout(resolve, 0));
}

describe('DbWorkspaceChunkAndEmbeddingCache', () => {
	let disposables: DisposableStore;
	let serviceCollection: TestingServiceCollection;
	let instantiationService: IInstantiationService;
	let workspaceIndex: MockWorkspaceFileIndex;
	let tempDirs: string[];
	let caches: IWorkspaceChunkAndEmbeddingCache[];

	beforeEach(() => {
		disposables = new DisposableStore();
		serviceCollection = disposables.add(createPlatformServices());
		instantiationService = serviceCollection.createTestingAccessor().get(IInstantiationService);
		workspaceIndex = new MockWorkspaceFileIndex();
		tempDirs = [];
		caches = [];
	});

	afterEach(async () => {
		for (const cache of caches) {
			cache.dispose();
		}
		disposables.dispose();
		for (const dir of tempDirs) {
			await fs.promises.rm(dir, { recursive: true, force: true });
		}
	});

	function createCache(cacheRoot?: URI): Promise<IWorkspaceChunkAndEmbeddingCache> {
		const cache = instantiationService.invokeFunction(accessor => createWorkspaceChunkAndEmbeddingCache(
			accessor,
			EmbeddingType.text3small_512,
			cacheRoot,
			workspaceIndex,
			CancellationToken.None,
		));
		return cache.then(c => {
			caches.push(c);
			return c;
		});
	}

	async function createTempCacheDir(): Promise<URI> {
		const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'chunk-cache-test-'));
		tempDirs.push(dir);
		return URI.file(dir);
	}

	it('stores computed chunks and returns them from get()', async () => {
		const cache = await createCache();
		const file = new TestFileRepresentation(URI.file('/workspace/a.ts'));
		const chunk = makeChunk(file.uri, 'chunk-a', makeEmbedding(EmbeddingType.text3small_512, 512));

		const computed = await cache.update(file, async () => [chunk]);
		await flushAsyncWork();

		assert.deepStrictEqual(computed, [chunk]);

		const stored = await cache.get(file);
		assert.strictEqual(stored?.length, 1);
		assert.strictEqual(stored[0].chunk.text, 'chunk-a');
		assert.strictEqual(stored[0].chunkHash, 'hash-chunk-a');
		assert.strictEqual(await cache.isIndexed(file), true);
	});

	it('exposes stored chunks by uri and chunk hash', async () => {
		const cache = await createCache();
		const file = new TestFileRepresentation(URI.file('/workspace/b.ts'));

		await cache.update(file, async () => [
			makeChunk(file.uri, 'chunk-b1', makeEmbedding(EmbeddingType.text3small_512, 512)),
			makeChunk(file.uri, 'chunk-b2', makeEmbedding(EmbeddingType.text3small_512, 512)),
		]);
		await flushAsyncWork();

		const chunks = cache.getCurrentChunksForUri(file.uri);
		assert.ok(chunks);
		assert.deepStrictEqual([...chunks.keys()].sort(), ['hash-chunk-b1', 'hash-chunk-b2']);
	});

	it('persists nothing when the chunks cannot be written', async () => {
		const cache = await createCache();
		const file = new TestFileRepresentation(URI.file('/workspace/c.ts'));
		// The metis embedding type is binary packed, so a length that is not a multiple of 8 makes
		// `packEmbedding` throw while rows are being inserted.
		const badEmbedding = makeEmbedding(EmbeddingType.metis_1024_I16_Binary, 3);

		await cache.update(file, async () => [
			makeChunk(file.uri, 'chunk-c1', badEmbedding),
		]);
		await flushAsyncWork();

		// A half-written entry must not be committed: previously the `Files` row survived the failed
		// chunk insert, so the file looked indexed but had no chunks.
		assert.strictEqual(await cache.get(file), undefined);
		assert.strictEqual(await cache.isIndexed(file), false);

		// ...and the cache has to stay usable, i.e. a later update can persist successfully.
		const goodChunk = makeChunk(file.uri, 'chunk-c2', makeEmbedding(EmbeddingType.text3small_512, 512));
		await cache.update(file, async () => [goodChunk]);
		await flushAsyncWork();

		const stored = await cache.get(file);
		assert.strictEqual(stored?.length, 1);
		assert.strictEqual(stored[0].chunk.text, 'chunk-c2');
	});

	it('does not persist anything when computing the chunks is rejected', async () => {
		const cache = await createCache();
		const file = new TestFileRepresentation(URI.file('/workspace/d.ts'));

		await cache.update(file, async () => undefined);
		await flushAsyncWork();

		assert.strictEqual(await cache.get(file), undefined);
		assert.strictEqual(await cache.isIndexed(file), false);
	});

	it('recovers from a cache file that is not a database', async () => {
		const cacheRoot = await createTempCacheDir();
		// A file that SQLite can never open.
		await fs.promises.writeFile(path.join(cacheRoot.fsPath, 'workspace-chunks.db'), 'this is definitely not a sqlite database');

		const cache = await createCache(cacheRoot);
		const file = new TestFileRepresentation(URI.file('/workspace/e.ts'));

		await cache.update(file, async () => [makeChunk(file.uri, 'chunk-e', makeEmbedding(EmbeddingType.text3small_512, 512))]);
		await flushAsyncWork();

		const stored = await cache.get(file);
		assert.strictEqual(stored?.length, 1);
		assert.strictEqual(stored[0].chunk.text, 'chunk-e');
	});

	it('recreates a cache database with an incompatible schema', async () => {
		const cacheRoot = await createTempCacheDir();
		const dbFile = path.join(cacheRoot.fsPath, 'workspace-chunks.db');

		// A database that opens fine, but whose `CacheMeta` table has the wrong columns. This makes
		// initialization fail rather than the open, which is the corrupt-cache path.
		const db = new sql.DatabaseSync(dbFile);
		try {
			db.exec('CREATE TABLE CacheMeta (id INTEGER PRIMARY KEY); CREATE TABLE Files (id INTEGER PRIMARY KEY);');
		} finally {
			db.close();
		}

		const cache = await createCache(cacheRoot);
		const file = new TestFileRepresentation(URI.file('/workspace/f.ts'));

		await cache.update(file, async () => [makeChunk(file.uri, 'chunk-f', makeEmbedding(EmbeddingType.text3small_512, 512))]);
		await flushAsyncWork();

		const stored = await cache.get(file);
		assert.strictEqual(stored?.length, 1);
		assert.strictEqual(stored[0].chunk.text, 'chunk-f');
		assert.strictEqual(fs.existsSync(dbFile), true, 'cache database should have been recreated');
	});

	it('drops files that are no longer in the workspace index', async () => {
		const cacheRoot = await createTempCacheDir();
		const uri = URI.file('/workspace/g.ts');
		const file = new TestFileRepresentation(uri);

		const first = await createCache(cacheRoot);
		await first.update(file, async () => [makeChunk(uri, 'chunk-g', makeEmbedding(EmbeddingType.text3small_512, 512))]);
		await flushAsyncWork();
		first.dispose();

		// Re-open with an index that no longer knows about the file.
		const reopened = await createCache(cacheRoot);
		assert.strictEqual(await reopened.get(file), undefined);
		assert.strictEqual(await reopened.isIndexed(file), false);
	});
});
