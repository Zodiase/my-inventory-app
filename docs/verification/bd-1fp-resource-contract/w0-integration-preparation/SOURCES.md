# Reference semantics, not runtime proof

- [Docker Desktop settings](https://docs.docker.com/desktop/settings-and-maintenance/settings/)
  documents the selected settings-store path and disk-image location setting.
- [Docker Desktop Mac storage FAQ](https://docs.docker.com/desktop/troubleshoot-and-support/faqs/macfaqs/)
  describes the VM disk-image backing file. The project's dated relocation note
  is historical context, not evidence of the current open backing-file mapping.
- [Linux proc documentation](https://docs.kernel.org/filesystems/proc.html)
  defines MemAvailable. It is distinct from total/free memory and from a cgroup
  process limit; the actual container/VM observation still needs proof.
- [Node filesystem API](https://nodejs.org/api/fs.html#fsstatfspath-options-callback)
  describes statfs and BigInt options. Runtime compatibility with the pinned
  fixture Node is unexecuted; current public documentation is not that proof.

No settings file, daemon, VM, volume or household database was queried for these
references. All runtime observations in source tests are injected synthetic data.

- [mongod command options](https://www.mongodb.com/docs/manual/reference/program/mongod/)
  documents --nounixsocket and the default /tmp socket location. Current docs
  corroborate the flag's purpose, not actual4.4.29 startup on an RO root.
