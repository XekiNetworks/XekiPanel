import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();
const NonNegativeSchema = z.number().finite().nonnegative();

const PathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes('\0') && !value.includes('\n') && !value.includes('\r'), 'invalid_path');

export const FileNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (value) => !value.includes('/') && !value.includes('\\') && !value.includes('\0') && value !== '.' && value !== '..',
    'invalid_file_name',
  );

export const FileModeSchema = z.string().regex(/^[0-7]{3,4}$/, 'invalid_mode');

export const FileEntryTypeSchema = z.enum(['file', 'dir', 'symlink', 'other']);
export type FileEntryType = z.infer<typeof FileEntryTypeSchema>;

export const FileEntrySchema = z.object({
  name: z.string(),
  path: PathSchema,
  type: FileEntryTypeSchema,
  size: NonNegativeSchema,
  mode: z.string().regex(/^[0-7]{3,4}$/),
  owner: z.string(),
  group: z.string(),
  uid: z.number().int().nonnegative(),
  gid: z.number().int().nonnegative(),
  modifiedAt: TimestampSchema,
  target: z.string().nullable().optional(),
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

export const FileMetaSchema = z.object({
  root: PathSchema,
  maxEditBytes: z.number().int().positive(),
});
export type FileMeta = z.infer<typeof FileMetaSchema>;

export const FileListParamsSchema = z.object({ path: PathSchema });
export type FileListParams = z.infer<typeof FileListParamsSchema>;

export const FileListResultSchema = z.object({
  path: PathSchema,
  parent: PathSchema.nullable(),
  entries: z.array(FileEntrySchema),
  total: z.number().int().nonnegative(),
});
export type FileListResult = z.infer<typeof FileListResultSchema>;

export const FilePathRequestSchema = z.object({ path: PathSchema });
export type FilePathRequest = z.infer<typeof FilePathRequestSchema>;

export const FileMkdirRequestSchema = z.object({ path: PathSchema, mode: FileModeSchema.optional() });
export type FileMkdirRequest = z.infer<typeof FileMkdirRequestSchema>;

export const FileRenameRequestSchema = z.object({ from: PathSchema, to: PathSchema });
export type FileRenameRequest = z.infer<typeof FileRenameRequestSchema>;

export const FileChmodRequestSchema = z.object({
  path: PathSchema,
  mode: FileModeSchema,
  recursive: z.boolean().optional().default(false),
});
export type FileChmodRequest = z.infer<typeof FileChmodRequestSchema>;

export const FileChownRequestSchema = z
  .object({
    path: PathSchema,
    owner: z.string().trim().max(128).optional(),
    group: z.string().trim().max(128).optional(),
    recursive: z.boolean().optional().default(false),
  })
  .refine((value) => Boolean(value.owner || value.group), { message: 'owner_or_group_required' });
export type FileChownRequest = z.infer<typeof FileChownRequestSchema>;

export const FileArchiveFormatSchema = z.enum(['tar.gz', 'zip']);
export type FileArchiveFormat = z.infer<typeof FileArchiveFormatSchema>;

export const FileCompressRequestSchema = z.object({
  path: PathSchema,
  format: FileArchiveFormatSchema,
  destination: PathSchema,
});
export type FileCompressRequest = z.infer<typeof FileCompressRequestSchema>;

export const FileCompressBatchRequestSchema = z.object({
  paths: z.array(PathSchema).min(1).max(200),
  format: FileArchiveFormatSchema,
  destination: PathSchema,
});
export type FileCompressBatchRequest = z.infer<typeof FileCompressBatchRequestSchema>;

export const FileExtractRequestSchema = z.object({
  path: PathSchema,
  destination: PathSchema,
});
export type FileExtractRequest = z.infer<typeof FileExtractRequestSchema>;

export const FileReadParamsSchema = z.object({ path: PathSchema });
export type FileReadParams = z.infer<typeof FileReadParamsSchema>;

export const FileReadResultSchema = z.object({
  path: PathSchema,
  content: z.string(),
  size: NonNegativeSchema,
  modifiedAt: TimestampSchema,
  mode: z.string(),
});
export type FileReadResult = z.infer<typeof FileReadResultSchema>;

export const FileWriteRequestSchema = z.object({
  path: PathSchema,
  content: z.string().max(16_000_000),
  expectedMtimeMs: TimestampSchema.optional(),
});
export type FileWriteRequest = z.infer<typeof FileWriteRequestSchema>;

export const FileWriteResultSchema = z.object({
  path: PathSchema,
  size: NonNegativeSchema,
  modifiedAt: TimestampSchema,
});
export type FileWriteResult = z.infer<typeof FileWriteResultSchema>;

export const FileArchiveResultSchema = z.object({
  path: PathSchema,
  size: NonNegativeSchema,
});
export type FileArchiveResult = z.infer<typeof FileArchiveResultSchema>;

export const FileExtractResultSchema = z.object({
  path: PathSchema,
  entries: z.number().int().nonnegative(),
});
export type FileExtractResult = z.infer<typeof FileExtractResultSchema>;

export const FileDownloadInfoSchema = z.object({
  name: z.string(),
  size: NonNegativeSchema,
});
export type FileDownloadInfo = z.infer<typeof FileDownloadInfoSchema>;

export const FileDownloadChunkRequestSchema = z.object({
  path: PathSchema,
  offset: z.number().int().nonnegative(),
  length: z.number().int().min(1).max(512 * 1024),
});
export type FileDownloadChunkRequest = z.infer<typeof FileDownloadChunkRequestSchema>;

export const FileDownloadChunkSchema = z.object({
  data: z.string(),
  eof: z.boolean(),
});
export type FileDownloadChunk = z.infer<typeof FileDownloadChunkSchema>;

export const FileDownloadTicketRequestSchema = z.object({ path: PathSchema });
export type FileDownloadTicketRequest = z.infer<typeof FileDownloadTicketRequestSchema>;

export const FileDownloadTicketSchema = z.object({
  ticket: z.string(),
  url: z.string(),
});
export type FileDownloadTicket = z.infer<typeof FileDownloadTicketSchema>;

export const TrashIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'invalid_trash_id');

export const TrashEntrySchema = z.object({
  id: TrashIdSchema,
  name: z.string(),
  originalPath: PathSchema,
  deletedAt: TimestampSchema,
  type: FileEntryTypeSchema,
  size: NonNegativeSchema,
});
export type TrashEntry = z.infer<typeof TrashEntrySchema>;

export const TrashListResultSchema = z.object({
  items: z.array(TrashEntrySchema),
  total: z.number().int().nonnegative(),
});
export type TrashListResult = z.infer<typeof TrashListResultSchema>;

export const TrashRestoreRequestSchema = z.object({
  id: TrashIdSchema,
  overwrite: z.boolean().optional().default(false),
});
export type TrashRestoreRequest = z.infer<typeof TrashRestoreRequestSchema>;

export const TrashDeleteRequestSchema = z.object({ id: TrashIdSchema });
export type TrashDeleteRequest = z.infer<typeof TrashDeleteRequestSchema>;

export const FileUploadQuerySchema = z.object({
  path: PathSchema,
  overwrite: z
    .union([z.literal('true'), z.literal('false'), z.literal('1'), z.literal('0')])
    .optional()
    .transform((value) => value === 'true' || value === '1'),
});
