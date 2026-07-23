# Security

## Supported version

Security fixes are applied to the latest version on the default branch.

## Reporting a vulnerability

Please report vulnerabilities privately through the repository owner's GitHub
profile rather than opening a public issue with exploit details.

Do not include API tokens, instrument credentials, proprietary captures, or
personal measurement files in an issue.

## Local-data model

The current application analyzes imported data locally. The REST adapter is
inactive until application code explicitly configures and invokes it. Never
hard-code bearer tokens in source code or commit them to the repository.

