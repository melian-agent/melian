# Let the filesystem decide whether a project exists

Doctor said a project under a linked directory was missing. The static runner followed the committed link and checked the project. Doctor now asks the same existence question on the local checkout. It reads no project content. Policy readers still reject links.

I tried all 17 paths against the runner on a committed fixture. The linked directory ran. The case variant skipped on this case-sensitive filesystem. The test takes the case answer from the host. A link present only in the working tree is visible to doctor but absent from a review of the commit.
