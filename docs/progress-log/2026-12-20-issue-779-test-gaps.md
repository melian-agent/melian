# Issue #779: two test gaps the rounds on 1ac99f5 found

[Pull request #802](https://github.com/melian-agent/melian/pull/802), for [issue #779](https://github.com/melian-agent/melian/issues/779), took two test gaps from [the Actions round on 1ac99f5](https://github.com/melian-agent/melian/actions/runs/50578355640) and the own-build round on the same head. Neither changes source.

- a90879d answers e592f5470795ec5c: a test that the workspace check leaves the host's environment as it was, since npm's loader writes its variables into the environment it is given. With the copy dropped, `env: host.env`, it fails with `expected { PATH: '/p', LANG: 'L', …(17) } to deeply equal { PATH: '/p', LANG: 'L' }`; it passes as the code stands.
- d05125e answers 7911722a628dda2a: the drift test took its expectation for each generic name from the object the walk reads, so deleting `gh` from `genericNames` passed. The test now pins the generic names literally, and deleting `gh` fails it with `expected [ 'melian', 'fish', 'gcloud', …(14) ] to deeply equal [ 'gh', 'melian', 'fish', …(15) ]`.

The other findings above advisory restate named limits: the kernel keyring (e3d8d66ec760fc06, [issue #812](https://github.com/melian-agent/melian/issues/812)), a listed credential that is a symbolic link (e02698e09f07df91, [issue #856](https://github.com/melian-agent/melian/issues/856)), host FIFOs (b051334b9db65bc0, [issue #819](https://github.com/melian-agent/melian/issues/819)) and doctor's image line (a902f5488abd218c, [issue #816](https://github.com/melian-agent/melian/issues/816)).
