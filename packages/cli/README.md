# Melian

Melian reviews a code change before it merges. It runs your static checks, then has models look for what would break, and a second model check each claim. It uses the model subscriptions and keys you already have.

Install it for your machine, outside any project:

```sh
npm install --global melian
cd your-project
melian doctor
melian review main
```

Do not add it to the project's own dependencies, and do not run it there with `npx`, which runs the project's own copy if it has one. A change under review could then replace the reviewer that judges it.

`melian doctor` says what is missing and how to set a model. [Your first review](https://github.com/melian-agent/melian/blob/main/docs/first-review.md) goes through each step, and [the project's page](https://github.com/melian-agent/melian) says how a review works.

Melian needs Node 26.13 or later, and git. It reviews on Linux and macOS.

`npm install --global melian@next` gets a build of the latest work, made at most once a day, which may break. It has an MIT licence.
