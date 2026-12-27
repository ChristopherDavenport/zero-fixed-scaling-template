// The contract is the source of truth for every shared type. Adding a
// hand-written type here that also appears in contract/openapi.yaml is how
// drift starts — put it in the contract instead.
export * from './generated/contract.js'
