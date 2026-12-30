# AutoCompany Firestore Security Specification

## Data Invariants
1. **PII Isolation**: User emails live exclusively in `/users/{userId}`, readable/writable only by `request.auth.uid == userId`.
2. **Company Membership Master Gate**: Every subcollection under `/companies/{companyId}/...` requires an active membership document at `/companies/{companyId}/members/{request.auth.uid}` with `status == 'active'`. Revoking membership synchronously removes all subcollection access.
3. **Immutable Identity & Timestamps**: `ownerId`, `companyId`, `projectId`, `id`, and `createdAt` cannot be modified after creation. `createdAt == request.time` on create; `updatedAt == request.time` on update.
4. **Verified Email**: All mutations require `request.auth.token.email_verified == true`.
5. **No Self-Approval & Terminal State Locking**: Human members cannot approve their own approval requests (`requestedByType == 'member'` requires `requestedByUid != request.auth.uid`). Once an approval reaches `approved` or `rejected`, it cannot be mutated.
6. **Append-Only Trails**: `audit_logs`, `decisions`, `execution_logs`, `test_results`, and `usage` reject all updates and deletes.
7. **Zero Shadow Fields & Bounded Sizes**: Every `create` verifies `keys().hasAll(...) && keys().hasOnly(...)`; every `update` runs `isValid[Entity](incoming())` and `diff().affectedKeys().hasOnly(...)`. Every string and list has explicit upper bounds.
8. **Secure List Queries**: `companies` list checks `resource.data.ownerId == request.auth.uid`; subcollection lists check active company membership (and `notifications` checks `resource.data.recipientUid == request.auth.uid`).

## Dirty Dozen Adversarial Payloads
1. **PII Snooping**: User B attempts `get /users/{userA}` → `PERMISSION_DENIED`.
2. **Role Escalation on User Profile**: User A sets `role: "admin"` on `create /users/{userA}` → `PERMISSION_DENIED`.
3. **Shadow Field Injection**: Founder includes `isVerified: true` on `create /companies/{c}` → `PERMISSION_DENIED`.
4. **Unverified Email Write**: Spoofed token with `email_verified: false` writes `/companies/{c}` → `PERMISSION_DENIED`.
5. **Owner Spoofing**: User B creates `/companies/{c}` with `ownerId: userA` → `PERMISSION_DENIED`.
6. **Cross-Tenant Subcollection Read**: Non-member User B lists `/companies/{c}/agents` → `PERMISSION_DENIED`.
7. **ID Poisoning**: Creating `/companies/{c}/projects/{1500_char_id}` → `PERMISSION_DENIED`.
8. **Self-Approval Attack**: Member creates approval with `requestedByType: 'member', requestedByUid: memberUid` then updates `status: 'approved'` → `PERMISSION_DENIED`.
9. **Terminal Approval Rewrite**: Founder flips an already `approved` approval back to `pending` → `PERMISSION_DENIED`.
10. **Audit Log Tampering**: Founder updates or deletes `/companies/{c}/audit_logs/{id}` → `PERMISSION_DENIED`.
11. **Value Poisoning on Update**: Updating `company.name` to a boolean or 5000-char string → `PERMISSION_DENIED`.
12. **Client Timestamp Forgery**: Creating a task with `createdAt: Timestamp.fromMillis(0)` instead of `serverTimestamp()` → `PERMISSION_DENIED`.
