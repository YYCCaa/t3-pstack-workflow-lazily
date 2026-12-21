import koffi from 'koffi'
import { relative } from 'node:path'
const kernel = koffi.load('kernel32.dll')
const openFile = kernel.func('intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t creation, uint32_t flags, void *templateFile)')
const finalPath = kernel.func('uint32_t __stdcall GetFinalPathNameByHandleW(intptr_t handle, void *buffer, uint32_t size, uint32_t flags)')
const close = kernel.func('int __stdcall CloseHandle(intptr_t handle)')
const streams = koffi.load('ntdll.dll').func('int32_t __stdcall NtQueryInformationFile(intptr_t handle, void *io, void *data, uint32_t size, uint32_t infoClass)')

export function pinFile(path) {
  const handle = openFile(path, 0x80000000, 1, null, 3, 0, null)
  if (Number(handle) === -1) throw Error('Cannot lock input for reading')
  const buffer = Buffer.alloc(65536)
  const length = finalPath(handle, buffer, buffer.length / 2, 0)
  const actual = buffer.toString('utf16le', 0, length * 2)
  if (!length || length >= buffer.length / 2 || !actual.startsWith('\\\\?\\') ||
      relative(path, actual.slice(4))) {
    close(handle)
    throw Error('Unexpected final handle path')
  }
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
