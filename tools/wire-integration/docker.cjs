'use strict';
const { PINS } = require('../wire-w0/config.cjs');
const { NativeHeld, ownerValid, shaValid } = require('../wire-native/gate.cjs');
const SOCKET = 'unix:///Users/xh/.docker/run/docker.sock'; // Requires future live capability proof; never probed here.
const INSPECT =
    '{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Image}},"network":{{json .HostConfig.NetworkMode}},"ports":{{json .HostConfig.PortBindings}},"readOnly":{{json .HostConfig.ReadonlyRootfs}},"owner":{{json (index .Config.Labels "inventory.w0.owner")}},"role":{{json (index .Config.Labels "inventory.w0.role")}},"running":{{json .State.Running}},"user":{{json .Config.User}},"userns":{{json .HostConfig.UsernsMode}},"pidMode":{{json .HostConfig.PidMode}},"limits":{"memory":{{json .HostConfig.Memory}},"cpu":{{json .HostConfig.NanoCpus}},"pids":{{json .HostConfig.PidsLimit}},"privileged":{{json .HostConfig.Privileged}},"capDrop":{{json .HostConfig.CapDrop}},"securityOpt":{{json .HostConfig.SecurityOpt}},"logConfig":{{json .HostConfig.LogConfig}},"mountPlans":{{json .HostConfig.Mounts}}},"mounts":[{{range $i,$m := .Mounts}}{{if $i}},{{end}}{"kind":{{json $m.Type}},"name":{{json $m.Name}},"target":{{json $m.Destination}},"source":{{json $m.Source}},"rw":{{json $m.RW}}}{{end}}]}';
const VINSPECT =
    '{"id":{{json .Name}},"name":{{json .Name}},"owner":{{json (index .Labels "inventory.w0.owner")}},"driver":{{json .Driver}}}';
const sterileEnv = () =>
    Object.freeze({
        PATH: '/usr/local/bin:/usr/bin:/bin',
        LANG: 'C.UTF-8',
        TZ: 'UTC',
        HOME: '/nonexistent',
        NODE_ENV: 'test',
    });
const volumeName = (owner, name) =>
    name === `inventory-wire-w0-${owner}-data` || name === `inventory-wire-w0-${owner}-config`;
function createIntegrationDocker({ gate, io, bundleRoot, owner, journal }) {
    if (!ownerValid(owner) || bundleRoot !== `/private/tmp/inventory-wire-w0-bundle-${owner}`)
        throw new NativeHeld('invalid_owned_path');
    const configRoot = `/private/tmp/inventory-wire-w0-control-${owner}/docker-config`,
        known = new Map();
    const check = (kind, id) => {
        if (!['container', 'volume'].includes(kind)) throw new NativeHeld('invalid_identity');
        if (kind === 'container' ? !shaValid(id) : !volumeName(owner, id)) throw new NativeHeld('invalid_identity');
    };
    const command = async (args) => {
        gate.assert();
        // io.execFixed is a bounded, no-shell executor; no arbitrary executable or host env.
        const result = await io.execFixed(
            '/usr/local/bin/docker',
            ['--host', SOCKET, '--config', configRoot, ...args],
            { env: sterileEnv(), shell: false, timeoutMs: 20000, maxBytes: 1048576 }
        );
        if (!result || !Number.isInteger(result.status)) throw new NativeHeld('command_unknown');
        return result;
    };
    const success = async (args) => {
        const r = await command(args);
        if (r.status !== 0) throw new NativeHeld('command_failed');
        return r.stdout;
    };
    return Object.freeze({
        async createVolume(plan) {
            if (plan.owner !== owner || !volumeName(owner, plan.name)) throw new NativeHeld('invalid_plan');
            const name = (
                await success([
                    'volume',
                    'create',
                    '--driver',
                    'local',
                    '--label',
                    'inventory.w0.owner=' + owner,
                    plan.name,
                ])
            ).trim();
            if (name !== plan.name) throw new NativeHeld('creation_unknown');
            known.set(name, { kind: 'volume', name });
            return name;
        },
        async createContainer(plan) {
            if (
                plan.owner !== owner ||
                !['anchor', 'mongo', 'runner'].includes(plan.role) ||
                plan.name !== `inventory-wire-w0-${owner}-${plan.role}` ||
                !Array.isArray(plan.publishedPorts) ||
                plan.publishedPorts.length !== 0 ||
                plan.image !== (plan.role === 'mongo' ? PINS.mongoImage : PINS.runnerImage) ||
                plan.network !== (plan.role === 'anchor' ? 'none' : 'container:' + plan.anchorId)
            )
                throw new NativeHeld('invalid_plan');
            if (plan.role !== 'anchor' && (!shaValid(plan.anchorId) || known.get(plan.anchorId)?.role !== 'anchor'))
                throw new NativeHeld('unconfirmed_anchor');
            const args = [
                'create',
                '--pull=never',
                '--name',
                plan.name,
                '--label',
                'inventory.w0.owner=' + owner,
                '--label',
                'inventory.w0.role=' + plan.role,
                '--network',
                plan.network,
                '--user',
                '0:0',
                '--cap-drop',
                'ALL',
                '--security-opt',
                'no-new-privileges',
                '--pids-limit',
                '128',
                '--memory',
                plan.role === 'mongo' ? '1g' : '256m',
                '--cpus',
                plan.role === 'mongo' ? '1' : '0.5',
                '--log-driver',
                'local',
                '--log-opt',
                'max-size=10m',
                '--log-opt',
                'max-file=2',
            ];
            for (const value of [
                'NODE_OPTIONS=',
                'NODE_PATH=',
                'MONGO_URL=',
                'MONGO_OPLOG_URL=',
                'INVENTORY_AGENT_TOKEN=',
                'HOME=/nonexistent',
                'NODE_ENV=test',
            ])
                args.push('--env', value);
            args.push('--read-only');
            if (plan.role === 'mongo')
                for (const [suffix, target] of [
                    ['data', '/data/db'],
                    ['config', '/data/configdb'],
                ]) {
                    const name = `inventory-wire-w0-${owner}-${suffix}`;
                    if (!known.has(name)) throw new NativeHeld('unconfirmed_volume');
                    args.push('--mount', `type=volume,source=${name},target=${target},volume-nocopy`);
                }
            else {
                args.push(
                    '--mount',
                    `type=bind,source=${bundleRoot},target=/fixture,readonly`,
                    '--mount',
                    `type=bind,source=/private/tmp/inventory-wire-w0-control-${owner}/entry-${plan.role === 'anchor' ? 'probe' : 'baseline'},target=/control,readonly`
                );
                if (plan.role === 'anchor')
                    for (const role of ['data', 'config']) {
                        const name = `inventory-wire-w0-${owner}-${role}`;
                        if (!known.has(name) || !journal.captured(name)) throw new NativeHeld('unconfirmed_volume');
                        args.push('--mount', `type=volume,source=${name},target=/probe-${role},readonly,volume-nocopy`);
                    }
            }
            args.push('--entrypoint', plan.role === 'mongo' ? 'mongod' : 'node', plan.image);
            if (plan.role === 'mongo')
                args.push(
                    '--replSet',
                    'wirew0',
                    '--bind_ip',
                    '127.0.0.1',
                    '--port',
                    '27017',
                    '--wiredTigerCacheSizeGB',
                    '0.25',
                    '--oplogSize',
                    '64',
                    '--nounixsocket'
                );
            else
                args.push(
                    '/fixture/integration-entry.cjs',
                    plan.role === 'anchor' ? 'probe-anchor' : 'baseline',
                    owner,
                    gate.bundleHash,
                    gate.contractId
                );
            const id = (await success(args)).trim();
            if (!shaValid(id)) throw new NativeHeld('creation_unknown');
            known.set(id, {
                kind: 'container',
                name: plan.name,
                role: plan.role,
                network: plan.network,
                readOnly: true,
            });
            return id;
        },
        async inspect(kind, id) {
            check(kind, id);
            const raw = await success(
                kind === 'container'
                    ? ['container', 'inspect', '--format', INSPECT, id]
                    : ['volume', 'inspect', '--format', VINSPECT, id]
            );
            let v;
            try {
                v = JSON.parse(raw);
            } catch {
                throw new NativeHeld('inspect_unknown');
            }
            if (!v || typeof v !== 'object' || typeof v.name !== 'string' || v.owner !== owner || !known.has(id))
                throw new NativeHeld('foreign_owner');
            if (kind === 'volume') {
                if (v.id !== id || v.name !== known.get(id).name || v.driver !== 'local')
                    throw new NativeHeld('foreign_volume');
                return { id, name: v.name, owner, mountpointExposed: false };
            }
            if (
                v.id !== id ||
                v.name.replace(/^\//u, '') !== known.get(id).name ||
                v.image !== (known.get(id).role === 'mongo' ? PINS.mongoImage : PINS.runnerImage) ||
                !Array.isArray(v.mounts)
            )
                throw new NativeHeld('inspect_unknown');
            if (
                v.user !== '0:0' ||
                v.userns === 'host' ||
                v.pidMode === 'host' ||
                v.role !== known.get(id).role ||
                v.network !== known.get(id).network ||
                v.readOnly !== known.get(id).readOnly ||
                Object.keys(v.ports ?? {}).length !== 0
            )
                throw new NativeHeld('foreign_configuration');
            const limits = v.limits;
            if (
                !limits ||
                limits.memory !== (known.get(id).role === 'mongo' ? 1073741824 : 268435456) ||
                limits.cpu !== (known.get(id).role === 'mongo' ? 1000000000 : 500000000) ||
                limits.pids !== 128 ||
                limits.privileged !== false ||
                !Array.isArray(limits.capDrop) ||
                !limits.capDrop.includes('ALL') ||
                !Array.isArray(limits.securityOpt) ||
                !limits.securityOpt.includes('no-new-privileges') ||
                limits.logConfig?.Type !== 'local' ||
                limits.logConfig?.Config?.['max-size'] !== '10m' ||
                limits.logConfig?.Config?.['max-file'] !== '2'
            )
                throw new NativeHeld('foreign_configuration');
            const mounts = v.mounts.map((m) => {
                if (!m || typeof m !== 'object') throw new NativeHeld('foreign_mount');
                if (m.kind === 'volume') {
                    if (!volumeName(owner, m.name)) throw new NativeHeld('foreign_mount');
                    const role = m.name.endsWith('-data') ? 'data' : 'config';
                    const target =
                        known.get(id).role === 'anchor'
                            ? '/probe-' + role
                            : role === 'data'
                              ? '/data/db'
                              : '/data/configdb';
                    if (
                        m.target !== target ||
                        m.rw !== (known.get(id).role === 'mongo') ||
                        known.get(id).role === 'runner' ||
                        !limits.mountPlans?.some(
                            (p) =>
                                p.Type === 'volume' &&
                                p.Source === m.name &&
                                p.Target === target &&
                                p.VolumeOptions?.NoCopy === true
                        )
                    )
                        throw new NativeHeld('foreign_mount');
                    return { kind: 'volume', id: m.name, target, readOnly: !m.rw, owner };
                }
                if (m.kind !== 'bind' || m.rw !== false) throw new NativeHeld('foreign_mount');
                if (m.source === bundleRoot && m.target === '/fixture')
                    return { kind: 'artifact', target: '/fixture', readOnly: true, state: 'built-readonly' };
                if (
                    m.source ===
                        `/private/tmp/inventory-wire-w0-control-${owner}/entry-${known.get(id).role === 'anchor' ? 'probe' : 'baseline'}` &&
                    m.target === '/control'
                )
                    return { kind: 'control', target: '/control', readOnly: true };
                throw new NativeHeld('foreign_mount');
            });
            const required = known.get(id).role === 'anchor' ? 4 : 2;
            if (mounts.length !== required || new Set(mounts.map((m) => m.target)).size !== required)
                throw new NativeHeld('foreign_mount');
            known.get(id).verified = true;
            return {
                id,
                name: v.name.replace(/^\//u, ''),
                owner,
                image: v.image,
                network: v.network,
                publishedPorts: Object.keys(v.ports ?? {}),
                readOnly: v.readOnly,
                running: v.running,
                mounts,
            };
        },
        async start(id) {
            check('container', id);
            await this.inspect('container', id);
            if (!known.has(id) || !journal?.captured(id)) throw new NativeHeld('uncaptured_identity');
            await success(['start', id]);
        },
        async stop(id) {
            check('container', id);
            await this.inspect('container', id);
            await success(['stop', '--time', '5', id]);
        },
        async removeContainer(id) {
            check('container', id);
            await this.inspect('container', id);
            await success(['rm', id]);
        },
        async removeVolume(id) {
            check('volume', id);
            await this.inspect('volume', id);
            await success(['volume', 'rm', id]);
        },
        async existence(kind, id) {
            check(kind, id);
            const r = await command(
                kind === 'container'
                    ? ['container', 'inspect', '--format', '{{.Id}}', id]
                    : ['volume', 'inspect', '--format', '{{.Name}}', id]
            );
            if (r.status === 0) return 'present';
            const accepted = [
                `Error response from daemon: No such container: ${id}`,
                `Error: No such object: ${id}`,
                `Error response from daemon: get ${id}: no such volume`,
            ];
            return r.status === 1 && accepted.includes((r.stderr ?? '').trim()) ? 'absent' : 'unknown';
        },
        async initializeReplica(mongoId) {
            check('container', mongoId);
            await this.inspect('container', mongoId);
            if (known.get(mongoId)?.role !== 'mongo' || !journal?.captured(mongoId))
                throw new NativeHeld('uncaptured_identity');
            const script =
                "var r=db.adminCommand({replSetInitiate:{_id:'wirew0',members:[{_id:0,host:'127.0.0.1:27017'}]}});print(JSON.stringify({ok:r.ok===1}));";
            const text = await success(['exec', mongoId, 'mongo', '--quiet', '--eval', script]);
            let result;
            try {
                result = JSON.parse(text);
            } catch {
                throw new NativeHeld('initialize_unknown');
            }
            if (result.ok !== true) throw new NativeHeld('initialize_unknown');
            return { ok: true };
        },
        async primaryStatus(mongoId) {
            check('container', mongoId);
            await this.inspect('container', mongoId);
            if (known.get(mongoId)?.role !== 'mongo' || !journal?.captured(mongoId))
                throw new NativeHeld('uncaptured_identity');
            const text = await success([
                'exec',
                mongoId,
                'mongo',
                '--quiet',
                '--eval',
                'print(JSON.stringify({primary:db.isMaster().ismaster===true}));',
            ]);
            let result;
            try {
                result = JSON.parse(text);
            } catch {
                throw new NativeHeld('readiness_unknown');
            }
            return { primary: result.primary === true };
        },
        async runEntry(runnerId, action) {
            check('container', runnerId);
            await this.inspect('container', runnerId);
            if (!journal?.captured(runnerId)) throw new NativeHeld('uncaptured_identity');
            if (known.get(runnerId)?.role !== 'runner' || action !== 'baseline') throw new NativeHeld('invalid_action');
            return success([
                'exec',
                runnerId,
                'node',
                '/fixture/w0-entry.cjs',
                action,
                owner,
                gate.bundleHash,
                gate.contractId,
            ]);
        },
    });
}
module.exports = { createIntegrationDocker, sterileEnv, SOCKET };
