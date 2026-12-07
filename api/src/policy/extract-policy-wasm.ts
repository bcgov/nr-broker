import { gunzipSync } from 'node:zlib';

/**
 * Extracts the `policy.wasm` entry from an OPA bundle `tar.gz` buffer.
 *
 * An OPA bundle is a gzip-compressed tar archive that contains `policy.wasm`
 * (the compiled policy) alongside the Rego sources and a manifest. This reads
 * the tar header by hand with only Node's `zlib`, so the module needs no extra
 * dependency.
 *
 * @param tarGz The raw `tar.gz` bytes of the bundle
 * @returns The bytes of the `policy.wasm` entry at the archive root
 * @throws when the archive is malformed or has no root `policy.wasm`
 */
export function extractPolicyWasm(tarGz: Buffer): Buffer {
  const tar = gunzipSync(tarGz);
  const blockSize = 512;

  const readString = (buffer: Buffer): string => {
    const end = buffer.indexOf(0);
    return buffer
      .subarray(0, end === -1 ? buffer.length : end)
      .toString('utf8')
      .trim();
  };

  const readOctal = (field: Buffer): number => {
    const value = readString(field);
    if (!value) {
      return 0;
    }
    const parsed = Number.parseInt(value, 8);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`Invalid tar size: ${value}`);
    }
    return parsed;
  };

  const parsePax = (data: Buffer): Record<string, string> => {
    const attributes: Record<string, string> = {};
    let offset = 0;
    while (offset < data.length) {
      const space = data.indexOf(0x20, offset);
      if (space === -1) {
        throw new Error('Malformed PAX header');
      }
      const recordLength = Number(data.toString('ascii', offset, space));
      const end = offset + recordLength;
      if (
        !Number.isSafeInteger(recordLength) ||
        recordLength <= space - offset + 1 ||
        end > data.length
      ) {
        throw new Error('Malformed PAX record length');
      }
      const record = data.toString('utf8', space + 1, end - 1);
      const equals = record.indexOf('=');
      if (equals !== -1) {
        attributes[record.slice(0, equals)] = record.slice(equals + 1);
      }
      offset = end;
    }
    return attributes;
  };

  const normalize = (name: string): string =>
    name.replace(/^(?:\.\/|\/)+/, '');

  let offset = 0;
  let longName: string | undefined;
  let globalPax: Record<string, string> = {};
  let localPax: Record<string, string> = {};

  while (offset + blockSize <= tar.length) {
    const header = tar.subarray(offset, offset + blockSize);
    if (header.every((byte) => byte === 0)) {
      break;
    }

    const headerName = readString(header.subarray(0, 100));
    const prefix = readString(header.subarray(345, 500));
    const name = prefix ? `${prefix}/${headerName}` : headerName;
    const type = header[156];
    const headerSize = readOctal(header.subarray(124, 136));
    const dataStart = offset + blockSize;
    const dataEnd = dataStart + headerSize;

    if (dataEnd > tar.length) {
      throw new Error('Truncated tar archive');
    }

    const data = tar.subarray(dataStart, dataEnd);

    if (type === 0x78 || type === 0x67) {
      // PAX local or global extended header
      const attributes = parsePax(data);
      if (type === 0x67) {
        globalPax = { ...globalPax, ...attributes };
      } else {
        localPax = { ...localPax, ...attributes };
      }
    } else if (type === 0x4c) {
      // GNU long name
      longName = readString(data);
    } else {
      const attributes = { ...globalPax, ...localPax };
      const entryName = attributes.path ?? longName ?? name;
      const size =
        attributes.size === undefined
          ? headerSize
          : Number(attributes.size);

      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        dataStart + size > tar.length
      ) {
        throw new Error('Invalid or truncated tar entry');
      }

      if (
        normalize(entryName) === 'policy.wasm' &&
        (type === 0 || type === 0x30)
      ) {
        // regular file
        return Buffer.from(tar.subarray(dataStart, dataStart + size));
      }

      localPax = {};
      longName = undefined;
    }

    offset = dataStart + Math.ceil(headerSize / blockSize) * blockSize;
  }

  throw new Error('policy.wasm was not found at the archive root');
}
