export type MediaType = 'photo' | 'video';

export interface Library {
  id: number;
  name: string;
  paths: string[];
  createdAt: string;
  updatedAt: string;
  scanStatus: string | null;
  scanStartedAt: string | null;
  scanFinishedAt: string | null;
  scanError: string | null;
}

export interface MediaItem {
  id: number;
  libraryId: number;
  libraryName: string;
  path: string;
  type: MediaType;
  mime: string;
  size: number;
  mtimeMs: number;
  hash: string;
  exifAt: string | null;
  width: number | null;
  height: number | null;
  thumbPath: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DirectoryItem {
  id: number;
  libraryId: number;
  libraryName: string;
  path: string;
  name: string;
  count: number;
  directCount: number;
  recursiveCount: number;
}

export interface ScanRun {
  id: number;
  libraryId: number;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  found: number;
  indexed: number;
  processed: number;
  total: number;
  percent: number;
  elapsedMs: number;
  etaMs: number | null;
  phase: 'enumerating' | 'scanning' | 'completed' | 'error';
  ratePerSec: number;
  updatedAt: string;
}

export interface MediaUpsert {
  libraryId: number;
  path: string;
  type: MediaType;
  mime: string;
  size: number;
  mtimeMs: number;
  hash: string;
  exifAt: string | null;
  width: number | null;
  height: number | null;
  thumbPath: string | null;
  error: string | null;
}
