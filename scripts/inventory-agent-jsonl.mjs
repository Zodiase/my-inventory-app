/** Sequential, bounded JSONL transport. No retry or cross-request transaction. */
import { spawn, spawnSync } from 'node:child_process';

export const MAX_REQUEST_BYTES = 32768;
const MAX_REPLY_BYTES = 8 * 1024 * 1024 + 65536;
const reads = new Set([
    'get',
    'lookup',
    'search',
    'history',
    'status',
    'children',
    'hierarchy',
    'getTag',
    'tags',
    'taggedItems',
]);
const writes = new Set(['create', 'update', 'move', 'lock', 'unlock', 'bindIdentity', 'createTag']);
const protocolError = () => new Error('bridge_protocol_error');

/** Count physical lines, reject oversize/invalid UTF-8 without retaining unbounded input. */
export async function* boundedLines(stream, limit) {
    let line = 0,
        chunks = [],
        bytes = 0,
        oversized = false;
    const decode = () => {
        const current = ++line;
        if (oversized) return { line: current, error: 'oversize' };
        try {
            return {
                line: current,
                text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)),
            };
        } catch {
            return { line: current, error: 'invalid_utf8' };
        }
    };
    for await (const raw of stream) {
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        let offset = 0;
        while (offset < chunk.length) {
            const newline = chunk.indexOf(10, offset);
            const end = newline === -1 ? chunk.length : newline;
            const part = chunk.subarray(offset, end);
            if (!oversized) {
                bytes += part.length;
                if (bytes > limit) {
                    oversized = true;
                    chunks = [];
                } else chunks.push(part);
            }
            if (newline === -1) break;
            yield decode();
            chunks = [];
            bytes = 0;
            oversized = false;
            offset = newline + 1;
        }
    }
    if (bytes > 0 || oversized) yield decode();
}

// Runs inside the one captured app container. Credential never crosses to host.
export const bridgeSource = String.raw`
const {createInterface}=require('node:readline');
const token=process.env.INVENTORY_AGENT_TOKEN;
if(!token||token.length<32) process.exit(78);
const output=x=>process.stdout.write(JSON.stringify(x)+'\n');
output({ready:true});
(async()=>{for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 const packet=JSON.parse(line);
 try{
  const r=await fetch('http://127.0.0.1:3000/api/agent/v1',{
   method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
   body:packet.body,signal:AbortSignal.timeout(15000)
  });
  const parts=[];let count=0;
  for await(const chunk of r.body){count+=chunk.length;if(count>8388608)throw Error('size');parts.push(chunk)}
  const response=JSON.parse(Buffer.concat(parts).toString('utf8'));
  output({line:packet.line,status:r.status,response});
 }catch{output({line:packet.line,transportError:true});break}
}})().catch(()=>process.exitCode=75);
`;
const timeout = async (promise, milliseconds) => {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(protocolError()), milliseconds);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
};
const write = async (stream, text) =>
    await new Promise((resolve, reject) => stream.write(text, (error) => (error ? reject(error) : resolve())));

// Current http.ts guards and service.ts pre-reservation validation map these
// explicit rejections to no domain write. Reserved failures become indeterminate;
// finally/unlock failures can instead become500 AFTER completion: never continue
// for internal/unknown codes, malformed bodies or inconsistent status pairs.
const classifyOutcome = (status, response, op) => {
    if (!response || typeof response !== 'object' || Array.isArray(response)) return 'uncertain';
    if (
        status === 200 &&
        response.ok === true &&
        !Object.hasOwn(response, 'error') &&
        Object.hasOwn(response, 'result') &&
        response.result !== null &&
        typeof response.result === 'object' &&
        !Array.isArray(response.result)
    )
        return 'success';
    const error = response.error;
    if (
        response.ok !== false ||
        !error ||
        typeof error !== 'object' ||
        Array.isArray(error) ||
        typeof error.code !== 'string' ||
        typeof error.message !== 'string' ||
        Object.keys(response).some((key) => !['ok', 'error'].includes(key)) ||
        Object.keys(error).some((key) => !['code', 'message'].includes(key))
    )
        return 'uncertain';
    if (
        (status === 401 && error.code === 'unauthorized') ||
        (status === 403 && error.code === 'forbidden') ||
        (status === 409 && error.code === 'indeterminate') ||
        (status === 404 && error.code === 'disabled')
    )
        return 'stop';
    if (
        ([400, 413, 415].includes(status) && error.code === 'invalid_input') ||
        (status === 404 && error.code === 'not_found') ||
        (status === 405 && error.code === 'method_not_allowed') ||
        (status === 409 && ['conflict', 'busy'].includes(error.code)) ||
        (op === 'search' && status === 503 && ['search_unavailable', 'search_not_caught_up'].includes(error.code))
    )
        return 'safe_rejection';
    return 'uncertain';
};

export async function runJsonl({
    project,
    allowMutation,
    input = process.stdin,
    output = process.stdout,
    stderr = process.stderr,
}) {
    // Compose/config is evaluated once, without printing config, env or stderr.
    const target = spawnSync(
        'docker',
        [
            'compose',
            '--project-directory',
            project,
            '-f',
            `${project}/docker-compose.yml`,
            'ps',
            '--status',
            'running',
            '-q',
            'meteorapp',
        ],
        { cwd: project, encoding: 'utf8', timeout: 15000, maxBuffer: 65536 }
    );
    const id = target.stdout?.trim();
    if (target.error || target.status !== 0 || !/^[a-f0-9]{64}$/u.test(id ?? '')) {
        stderr.write('Batch startup failed: could not resolve one running app container. Nothing was sent.\n');
        return 69;
    }
    const child = spawn('docker', ['exec', '-i', id, 'node', '-e', bridgeSource], {
        cwd: project,
        stdio: ['pipe', 'pipe', 'ignore'],
    });
    let spawnError;
    child.on('error', (error) => {
        spawnError = error;
    });
    child.stdin.on('error', () => {
        /* surfaced by the bounded response/write wait */
    });
    const replies = boundedLines(child.stdout, MAX_REPLY_BYTES)[Symbol.asyncIterator]();
    const next = async (milliseconds) => {
        const value = await timeout(replies.next(), milliseconds);
        if (spawnError || value.done || value.value.error) throw protocolError();
        try {
            return JSON.parse(value.value.text);
        } catch {
            throw protocolError();
        }
    };
    let failed = false;
    try {
        const ready = await next(10000);
        if (ready.ready !== true || Object.keys(ready).length !== 1) throw protocolError();
    } catch {
        child.stdin.end();
        child.kill();
        stderr.write('Batch startup failed: bridge was not ready. Nothing was sent.\n');
        return 69;
    }
    const emit = async (frame) => await write(output, JSON.stringify(frame) + '\n');
    try {
        for await (const entry of boundedLines(input, MAX_REQUEST_BYTES)) {
            let request;
            try {
                if (entry.error) throw protocolError();
                request = JSON.parse(entry.text);
                if (
                    !request ||
                    typeof request !== 'object' ||
                    Array.isArray(request) ||
                    (!reads.has(request.op) && !writes.has(request.op))
                )
                    throw protocolError();
            } catch {
                failed = true;
                await emit({
                    line: entry.line,
                    attempted: false,
                    error: {
                        code: 'client_invalid_input',
                        message: 'Expected one supported request of at most 32768 UTF-8 bytes on this line.',
                    },
                });
                continue;
            }
            const identity = {
                line: entry.line,
                op: request.op,
                ...(typeof request.requestId === 'string' ? { requestId: request.requestId } : {}),
            };
            if (writes.has(request.op) && !allowMutation) {
                failed = true;
                await emit({
                    ...identity,
                    attempted: false,
                    error: {
                        code: 'mutation_not_allowed',
                        message: 'Mutation requires --allow-mutation and an independently audited request.',
                    },
                });
                continue;
            }
            let reply;
            try {
                await write(child.stdin, JSON.stringify({ line: entry.line, body: entry.text }) + '\n');
                reply = await next(30000);
                if (
                    reply.line !== entry.line ||
                    reply.transportError ||
                    !Number.isInteger(reply.status) ||
                    reply.status < 100 ||
                    reply.status > 599 ||
                    !Object.hasOwn(reply, 'response')
                )
                    throw protocolError();
            } catch {
                await emit({
                    ...identity,
                    attempted: true,
                    error: {
                        code: 'transport_uncertain',
                        message:
                            'No trustworthy final response. Inspect status/history with the original requestId; do not retry with a new ID. Remaining lines were not attempted.',
                    },
                });
                return 75;
            }
            const outcome = classifyOutcome(reply.status, reply.response, request.op);
            await emit({
                ...identity,
                attempted: true,
                status: reply.status,
                response: reply.response,
                ...(outcome === 'uncertain'
                    ? {
                          error: {
                              code: 'response_uncertain',
                              message:
                                  'Response is not a proven success or pre-write rejection. Reconcile the original requestId; remaining lines were not attempted.',
                          },
                      }
                    : {}),
            });
            if (outcome === 'uncertain' || outcome === 'stop') return 75;
            if (outcome === 'safe_rejection') failed = true;
        }
        return failed ? 1 : 0;
    } catch {
        // Never print child errors, request bodies, credentials or environment.
        stderr.write(
            'Batch stream failed. Preserve prior frames and reconcile the last attempted request before resuming.\n'
        );
        return 75;
    } finally {
        child.stdin.end();
        // Killing the Docker client does not guarantee in-container cancellation;
        // an active fetch retains its independent 15s deadline.
        child.kill();
    }
}
