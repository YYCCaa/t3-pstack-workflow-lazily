import koffi from 'koffi'
import { relative } from 'node:path'

const FILE_SHARE_READ = 0x1
const FILE_SHARE_WRITE = 0x2
const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
const FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000

const kernel = koffi.load('kernel32.dll')
const openFile = kernel.func('intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t creation, uint32_t flags, void *templateFile)')
const finalPath = kernel.func('uint32_t __stdcall GetFinalPathNameByHandleW(intptr_t handle, void *buffer, uint32_t size, uint32_t flags)')
const close = kernel.func('int __stdcall CloseHandle(intptr_t handle)')
const streams = koffi.load('ntdll.dll').func('int32_t __stdcall NtQueryInformationFile(intptr_t handle, void *io, void *data, uint32_t size, uint32_t infoClass)')

function pin(path, flags, share = FILE_SHARE_READ) {
  const handle = openFile(path, 0x80000000, share, null, 3, flags, null)
  if (Number(handle) === -1) throw Error('Cannot lock input for reading')
  const buffer = Buffer.alloc(65536)
  const length = finalPath(handle, buffer, buffer.length / 2, 0)
  const actual = buffer.toString('utf16le', 0, length * 2)
  if (!length || length >= buffer.length / 2 || !actual.startsWith('\\\\?\\') ||
      relative(path, actual.slice(4))) {
    close(handle)
    throw Error('Unexpected final handle path')
  }
  return handle
}

const attributes = kernel.func('int __stdcall GetFileInformationByHandleEx(intptr_t handle, uint32_t infoClass, void *data, uint32_t size)')

export function pinDirectory(path, { projectRoot = false } = {}) {
  const share = projectRoot ? FILE_SHARE_READ | FILE_SHARE_WRITE : FILE_SHARE_READ
  const handle = pin(path, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, share)
  const info = Buffer.alloc(8)
  if (!attributes(handle, 9, info, info.length) || (info.readUInt32LE() & 0x410) !== 0x10) {
    close(handle)
    throw Error('Expected a directory without a reparse point')
  }
  return () => close(handle)
}

// Keep an existing audit file in place while the container reopens it for writing.
export function pinAuditFile(path) {
  const handle = pin(path, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ | FILE_SHARE_WRITE)
  const info = Buffer.alloc(8)
  if (!attributes(handle, 9, info, info.length) || (info.readUInt32LE() & 0x410) !== 0) {
    close(handle)
    throw Error('Expected an audit file without a reparse point')
  }
  return () => close(handle)
}

export function pinFile(path) {
  const handle = pin(path, 0)
  const info = Buffer.alloc(1024)
  const FileStreamInformation = 22
  if (streams(handle, Buffer.alloc(16), info, info.length, FileStreamInformation) !== 0 ||
      info.readUInt32LE(0) !== 0 || info.readUInt32LE(4) !== 14 ||
      info.toString('utf16le', 24, 38) !== '::$DATA') {
    close(handle)
    throw Error('Unsupported file streams')
  }
  return () => close(handle)
}
