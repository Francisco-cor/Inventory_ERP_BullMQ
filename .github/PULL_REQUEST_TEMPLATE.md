## Summary

Describe the change and the problem it solves.

## Related issue

Closes #

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Breaking change (API, event payload, or environment contract)
- [ ] Documentation
- [ ] Refactor or performance
- [ ] CI, build, or dependencies

## How it was tested

List the commands you ran and the result. Include the relevant service, endpoint, or event.

```text
# example
npm run test:unit
npm run test:integration --workspace=@erp/svc-ordenes
```

## Checklist

- [ ] I read [CONTRIBUTING.md](../CONTRIBUTING.md) and followed the commit and review rules.
- [ ] The change is covered by tests, or I explained why a test is not feasible.
- [ ] I ran the checks that match this change: lint, format, type-check, unit, integration,
      dashboard, or E2E.
- [ ] I updated the documentation, the `.env.example` contract, or the ADRs when the public
      behavior changed.
- [ ] I added a CHANGELOG entry for a user-visible change.
- [ ] I removed secrets, tokens, private keys, and customer data from the diff and logs.
- [ ] I did not edit an applied migration or commit generated `dist/`, coverage, or certificates.

## Notes for reviewers

Anything that is hard to verify, a known limitation, or a follow-up that is out of scope.
