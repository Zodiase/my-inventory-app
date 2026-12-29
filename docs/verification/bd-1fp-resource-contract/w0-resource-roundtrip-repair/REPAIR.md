# Probe permission roundtrip repair — source/mock only

Base838d2a986c0a4c9866f30bd03f35e8a4278de719. Immediate coordinator/source
01a0e625-deaa-7792-8930-c8649c432096. Existingbd-1fp.1 remains in progress;
zero descendants. Frozen838 worktree/bundle is preserved byte-for-byte.

Independent review's sole blocker: observeProbe omitted volume uid/gid/mode,
while positiveResources required them. The previous composition mock supplied
those fields itself, masking the real boundary failure. Failure was conservative
before Mongo allocation, not evidence of data loss or an authority bypass.

The producer now serializes Number(stat.uid), Number(stat.gid), and the observed
permission bits (stat.mode &0777) as octal. Its existing ownership/mode rejection
stays intact. There are no hardcoded permission facts and no consumer relaxation.
All code from positiveResources onward, including usage predicates, is unchanged.
The composition mock now calls the actual producer with injected filesystem
inputs. It does not augment the resulting permission fields.

## RED/GREEN evidence

New actual producer→consumer regression and real-producer composition input:
40groups,35PASS/5FAIL before the producer fix. After the narrow serialization
fix:40/40PASS, zero skips. The new group covers both empty=true and later modes,
two observed permission modes0755/0700, four positive roundtrips and48 field
removal/invalid uid/gid/mode negative cases across both volumes. Prior unrelated
118groups are carried from unchanged source evidence, NOT claimed as rerun.

The unchanged independent reproduction body is archived verbatim with SHA256
b6a136e13fc399a3e89bf78e80e20bf8addbe8883f8bf584e4ac2087600ebc14.
Run it through the retained bounded wrapper, not standalone: its original report
path belongs to verifier evidence. The wrapper redirects ONLY that report write
to own output; GREEN remaps ONLY the resources module to this repair worktree.
All original frozen-source/bundle/hash/compiled comparisons remain against838.

The original oracle deliberately asserts the BUG EXISTS. On RED its assertions
pass (exit0). On repaired GREEN its unchanged bug-expecting assertion fails with
Missing expected exception (oracle exit1); the wrapper explicitly verifies this
expected inversion and succeeds. This is not claimed as an unchanged positive
suite passing GREEN. The separate real roundtrip regression supplies positive
GREEN plus negative coverage without injecting fields into producer output.
The wrapper's sourceChanged:false means it did not edit its input source during
the check; the actual repair diff is separately retained and described above.

## Artifact/safety boundary

A distinct new held local bundle is rebuilt from this separate source tree.
The artifact receipt records exact owner/path/hash/read-only mappings. Only
resources.cjs changes among34 runtime mappings; all five compiled writer outputs
match the historical bundle. Both activation gates remain null; no registry,
lease, native binding, driver, resource probe, Docker/container/socket/Mongo,
process fault, installation, household operation or live configuration change.
No runtime resources created or removed. The2GiB target remains not a quota.

Next: independent narrow source/roundtrip/artifact review. The external execution
packet remains DRAFT/BLOCKED and may be retargeted only after repair acceptance.
No activation diff was applied; no W0/W1-W6/live authority follows. Full writer
business/mixed/journal/legacy/failover gates remain open. The coordinator owns
tracker reconciliation; failed-context tracker access was not retried/repaired.
