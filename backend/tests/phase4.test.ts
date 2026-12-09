import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { unzipSync } from 'fflate';
import {
  IncomingFileAssembler,
  validateFileMetaMessage,
  validateResumeProbeMessage,
} from '../../src/services/chunkProtocol.ts';
import { transferStore } from '../../src/services/transferStore.ts';
import {
  extractTopFolderName,
  mapFileToQueuedFile,
  sanitizeRelativePath,
} from '../../src/utils/folderScanner.ts';
import { IncrementalSha256 } from '../../src/utils/sha256.ts';
import {
  buildZipBlobFromEntries,
  deduplicateZipPath,
} from '../../src/utils/zipDownloader.ts';

async function runPhase4Tests() {
  const results: string[] = [];

  // 1. Folder relativePath sanitization & traversal protection
  assert.equal(
    sanitizeRelativePath('../../etc/passwd'),
    'etc/passwd'
  );
  assert.equal(
    sanitizeRelativePath('\\Projects\\WebApp\\src\\index.ts'),
    'Projects/WebApp/src/index.ts'
  );
  assert.equal(
    sanitizeRelativePath('/leading/slash/./sub/../file.txt'),
    'leading/slash/sub/file.txt'
  );
  assert.equal(extractTopFolderName('Assets/Icons/logo.svg'), 'Assets');
  assert.equal(extractTopFolderName('single.txt'), undefined);

  const metaWithPath = validateFileMetaMessage({
    kind: 'file-meta',
    transferId: 'tx-folder-001',
    transferKey: 'room1::Assets/Icons/logo.svg::1024::1700000',
    transferSeq: 1,
    fileName: 'logo.svg',
    relativePath: '../../Assets/Icons/logo.svg',
    fileSize: 1024,
    mimeType: 'image/svg+xml',
    chunkSize: 8192,
    totalChunks: 1,
  });
  assert(metaWithPath);
  assert.equal(metaWithPath.relativePath, 'Assets/Icons/logo.svg');

  const validProbe = validateResumeProbeMessage({
    kind: 'resume-probe',
    transferId: 'tx-probe-1',
    transferKey: 'key-probe-1',
    transferSeq: 2,
    fileName: 'video.mp4',
    relativePath: 'Media/video.mp4',
    fileSize: 65536,
    mimeType: 'video/mp4',
    chunkSize: 16384,
    totalChunks: 4,
  });
  assert(validProbe);
  assert.equal(validProbe.totalChunks, 4);
  results.push(
    'PASS: Folder relativePath sanitization, metadata validation & resume-probe schema'
  );

  // 2. IncrementalSha256 exportState / restoreState across non-block-aligned mid-transfer pause
  const fullData = crypto.randomBytes(75_123); // Non-multiple of 64 bytes & 16 KB
  const expectedSha = crypto.createHash('sha256').update(fullData).digest('hex');

  const splitPoint = 33_019; // Intentionally mid-64-byte SHA block
  const hasherPart1 = new IncrementalSha256();
  hasherPart1.update(fullData.subarray(0, splitPoint));
  const savedState = hasherPart1.exportState();

  const hasherRestored = IncrementalSha256.restoreState(savedState);
  hasherRestored.update(fullData.subarray(splitPoint));
  assert.equal(hasherRestored.digestHex(), expectedSha);
  results.push(
    'PASS: IncrementalSha256 exportState/restoreState matches Node SHA-256 across pause/resume'
  );

  // 3. Simulated disconnect + checkpoint persistence + resume from chunk 2 of 4 + finalization
  const chunkSize = 16 * 1024;
  const totalSize = 60_000; // 4 chunks (16384, 16384, 16384, 10848)
  const testPayload = crypto.randomBytes(totalSize);
  const testSha = crypto.createHash('sha256').update(testPayload).digest('hex');
  const transferKey = 'BF-ROOM-1::Docs/Archive/big.bin::60000::123';

  const initialMeta = validateFileMetaMessage({
    kind: 'file-meta',
    transferId: 'tx-resume-1',
    transferKey,
    transferSeq: 1,
    fileName: 'big.bin',
    relativePath: 'Docs/Archive/big.bin',
    fileSize: totalSize,
    mimeType: 'application/octet-stream',
    chunkSize,
    totalChunks: 4,
  })!;

  const assembler1 = new IncomingFileAssembler(initialMeta, {
    roomCode: 'BF-ROOM-1',
  });
  // Receive chunks 0 and 1 before network interruption
  assert.equal(
    assembler1.appendChunk(0, testPayload.subarray(0, chunkSize)).accepted,
    true
  );
  assert.equal(
    assembler1.appendChunk(1, testPayload.subarray(chunkSize, chunkSize * 2)).accepted,
    true
  );
  const checkpointFlush = await assembler1.flushCheckpoint();
  assert.equal(checkpointFlush.nextChunkIndex, 2);
  assert.equal(checkpointFlush.verifiedBytes, chunkSize * 2);

  // Simulate Peer Reconnect + checkpoint restoration
  const storedCheckpoint = await transferStore.getCheckpoint(transferKey);
  assert(storedCheckpoint);
  assert.equal(storedCheckpoint.nextChunkIndex, 2);
  const persistedChunks = await transferStore.readPersistedChunks(
    transferKey,
    storedCheckpoint.nextChunkIndex
  );
  assert(persistedChunks && persistedChunks.length === 2);

  const resumedMeta = { ...initialMeta, transferSeq: 7 };
  const assembler2 = new IncomingFileAssembler(resumedMeta, {
    roomCode: 'BF-ROOM-1',
    persistedChunkCount: storedCheckpoint.nextChunkIndex,
    verifiedBytes: storedCheckpoint.verifiedBytes,
    sha256State: storedCheckpoint.sha256State,
  });

  // Receive remaining chunks 2 and 3
  assert.equal(
    assembler2.appendChunk(2, testPayload.subarray(chunkSize * 2, chunkSize * 3)).accepted,
    true
  );
  assert.equal(
    assembler2.appendChunk(3, testPayload.subarray(chunkSize * 3)).accepted,
    true
  );

  const finalized = await assembler2.finalizeAsync(testSha);
  assert.equal(finalized.ok, true);
  assert.equal(finalized.integrityVerified, true);
  assert.equal(finalized.sha256, testSha);
  assert(finalized.blob);
  assert.equal(finalized.blob.size, totalSize);
  const assembledBytes = new Uint8Array(await finalized.blob.arrayBuffer());
  assert.equal(Buffer.compare(Buffer.from(assembledBytes), testPayload), 0);
  // Checkpoint should be cleaned up automatically upon completion
  assert.equal(await transferStore.getCheckpoint(transferKey), null);
  results.push(
    'PASS: Disconnect checkpointing, resume from nextChunkIndex=2, and full SHA-256 verification'
  );

  // 4. Streaming ZIP export via fflate (nested folders, duplicate filenames, empty folders)
  const usedPaths = new Set<string>();
  assert.equal(deduplicateZipPath('photos/pic.jpg', usedPaths), 'photos/pic.jpg');
  assert.equal(deduplicateZipPath('photos/pic.jpg', usedPaths), 'photos/pic (1).jpg');
  assert.equal(deduplicateZipPath('photos/pic.jpg', usedPaths), 'photos/pic (2).jpg');

  const file1Bytes = Buffer.from('Hello root document');
  const file2Bytes = Buffer.from('Nested photo content 1');
  const file3Bytes = Buffer.from('Duplicate filename photo content');

  const zipResult = await buildZipBlobFromEntries(
    [
      {
        fileName: 'readme.txt',
        relativePath: 'Project/readme.txt',
        blob: new Blob([file1Bytes], { type: 'text/plain' }),
      },
      {
        fileName: 'shot.png',
        relativePath: 'Project/Assets/shot.png',
        blob: new Blob([file2Bytes], { type: 'image/png' }),
      },
      {
        fileName: 'shot.png',
        relativePath: 'Project/Assets/shot.png',
        blob: new Blob([file3Bytes], { type: 'image/png' }),
      },
    ],
    'Project.zip',
    ['Project/EmptySubfolder']
  );

  assert.equal(zipResult.fileCount, 3);
  assert.equal(zipResult.emptyFolderCount, 1);

  const zipBuffer = new Uint8Array(await zipResult.blob.arrayBuffer());
  const extracted = unzipSync(zipBuffer);
  assert.equal(
    Buffer.from(extracted['Project/readme.txt']).toString('utf8'),
    'Hello root document'
  );
  assert.equal(
    Buffer.from(extracted['Project/Assets/shot.png']).toString('utf8'),
    'Nested photo content 1'
  );
  assert.equal(
    Buffer.from(extracted['Project/Assets/shot (1).png']).toString('utf8'),
    'Duplicate filename photo content'
  );
  assert('Project/EmptySubfolder/' in extracted);
  results.push(
    'PASS: Streaming ZIP export preserves nested folders, deduplicates collisions & keeps empty folders'
  );

  // 5. Duplicate queue key detection & metadata-only transfer history
  const sampleFile = new File([Buffer.from('abc')], 'notes.txt', {
    type: 'text/plain',
    lastModified: 1700001000,
  });
  const q1 = mapFileToQueuedFile(sampleFile, 'Work/notes.txt', false);
  const q2 = mapFileToQueuedFile(sampleFile, 'Work/notes.txt', false);
  assert.equal(q1.dedupeKey, q2.dedupeKey);
  assert.equal(q1.folderName, 'Work');

  await transferStore.clearHistory();
  await transferStore.addHistoryEntry({
    id: 'hist-1',
    fileName: 'notes.txt',
    relativePath: 'Work/notes.txt',
    fileSize: 3,
    direction: 'outgoing',
    timestamp: Date.now(),
    deviceName: 'Peer Pixel 8',
    durationMs: 420,
    status: 'completed',
    integrityVerified: true,
    sha256: 'abc123',
  });
  const historyRows = await transferStore.getHistory();
  assert.equal(historyRows.length, 1);
  assert.equal(historyRows[0].fileName, 'notes.txt');
  assert.equal('blob' in historyRows[0], false);
  await transferStore.clearHistory();
  assert.equal((await transferStore.getHistory()).length, 0);
  results.push(
    'PASS: Queue deduplication keys and metadata-only transfer history store verified'
  );

  console.log('\n=== PHASE 4 ADVANCED FILE MANAGEMENT TEST REPORT ===');
  for (const line of results) {
    console.log(line);
  }
  console.log(`Total Passed: ${results.length}/${results.length}\n`);
}

runPhase4Tests().catch((err) => {
  console.error('PHASE 4 TEST FAILURE:', err);
  process.exit(1);
});
