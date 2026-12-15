import { createConnection } from 'node:net';

export interface MalwareScanResult {
  status: 'CLEAN' | 'INFECTED' | 'UNAVAILABLE';
  signature: string | null;
  detail: string | null;
}

export interface MalwareScanner {
  scan(buffer: Buffer): Promise<MalwareScanResult>;
}

/**
 * ClamAV clamd TCP INSTREAM client (fail-closed per T10 / docs/08-SECURITY.md).
 * Any connection failure, timeout, or unexpected clamd response returns UNAVAILABLE so the file stays quarantined.
 */
export class ClamAvScanner implements MalwareScanner {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(options: { host?: string; port?: number; timeoutMs?: number } = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 3310;
    this.timeoutMs = options.timeoutMs ?? 8_000;
  }

  scan(buffer: Buffer): Promise<MalwareScanResult> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (res: MalwareScanResult) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(res);
      };

      const socket = createConnection({ host: this.host, port: this.port });
      socket.setTimeout(this.timeoutMs);

      const chunks: Buffer[] = [];

      socket.on('connect', () => {
        socket.write(Buffer.from('zINSTREAM\0', 'ascii'));
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < buffer.length; offset += chunkSize) {
          const slice = buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length));
          const lenBuf = Buffer.alloc(4);
          lenBuf.writeUInt32BE(slice.length, 0);
          socket.write(lenBuf);
          socket.write(slice);
        }
        const zeroBuf = Buffer.alloc(4);
        zeroBuf.writeUInt32BE(0, 0);
        socket.write(zeroBuf);
      });

      socket.on('data', (data) => chunks.push(data));

      socket.on('end', () => {
        const reply = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
        if (reply.endsWith('OK')) {
          done({ status: 'CLEAN', signature: null, detail: reply });
          return;
        }
        const foundMatch = /stream:\s*(.+?)\s+FOUND$/i.exec(reply);
        if (foundMatch) {
          done({ status: 'INFECTED', signature: foundMatch[1] ?? 'MALWARE', detail: reply });
          return;
        }
        done({ status: 'UNAVAILABLE', signature: null, detail: reply || 'CLAMD_UNEXPECTED_REPLY' });
      });

      socket.on('timeout', () => {
        done({ status: 'UNAVAILABLE', signature: null, detail: 'CLAMD_TIMEOUT' });
      });

      socket.on('error', (err) => {
        done({ status: 'UNAVAILABLE', signature: null, detail: `CLAMD_ERROR:${err.message}` });
      });
    });
  }
}
