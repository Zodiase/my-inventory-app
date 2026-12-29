'use strict';
// No runtime contract is approved in this source-only preparation slice.
const ACTIVE_W0_CONTRACT = null;
class NativeHeld extends Error {
    constructor(code = 'native_execution_held') {
        super('Native W0 stopped: ' + code);
        this.name = 'NativeHeld';
        this.code = code;
    }
}
const ownerValid = (x) =>
    typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(x);
const shaValid = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/u.test(x);
function authority(input = {}, io) {
    if (input.run !== true)
        return Object.freeze({
            enabled: false,
            assert() {
                throw new NativeHeld();
            },
        });
    if (
        input.mode === 'mock-io' &&
        io?.kind === 'guarded-mock' &&
        ownerValid(input.owner) &&
        shaValid(input.bundleHash)
    )
        return Object.freeze({
            enabled: true,
            mock: true,
            owner: input.owner,
            bundleHash: input.bundleHash,
            contractId: 'MOCK_ONLY',
            assert() {},
        });
    // Future activation requires a separate reviewed contract, exact source/bundle/owner pins,
    // fresh lease/resource proof. No env/CLI boolean or caller token activates a null contract.
    if (ACTIVE_W0_CONTRACT === null) throw new NativeHeld();
    if (
        input.contractId !== ACTIVE_W0_CONTRACT.id ||
        input.owner !== ACTIVE_W0_CONTRACT.owner ||
        input.bundleHash !== ACTIVE_W0_CONTRACT.bundleHash
    )
        throw new NativeHeld('contract_mismatch');
    const assert = () => {
        const now = Date.now();
        if (now < ACTIVE_W0_CONTRACT.startsAt || now > ACTIVE_W0_CONTRACT.endsAt) throw new NativeHeld('lease_expired');
    };
    assert();
    return Object.freeze({
        enabled: true,
        mock: false,
        owner: input.owner,
        bundleHash: input.bundleHash,
        contractId: input.contractId,
        assert,
    });
}
module.exports = { authority, NativeHeld, ACTIVE_W0_CONTRACT, ownerValid, shaValid };
