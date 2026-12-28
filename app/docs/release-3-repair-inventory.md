# Release 3 later-repair inventory

Every first-parent merge after integration cut `400f53c671eca21ea80b9ddcf67d61d2af06e09a`
was evaluated through `21ebc01050b1ff27c1a345368381e5471a6336c7` (#927).
Needed repairs are scoped to code present in release 3; later functionality and
migrations are not admitted. Finished release 2 remains an ancestor by an ordinary merge.

`Yes — retained` means finished release 2 or the earlier release-3 composition
already supplies the repair. `Yes — scoped` means applicable code and regressions
are taken, not the whole later merge. Each reason has exactly five words.

| Pull request | Needed? | Reason (five words) |
|---|---|---|
| #749 | No | New host isolation remains excluded. |
| #741 | No | Later member transfer functionality excluded. |
| #755 | No | Independent chunk optimization remains deferred. |
| #751 | No | New host isolation remains excluded. |
| #727 | No | Later storefront functionality remains excluded. |
| #747 | No | New host isolation remains excluded. |
| #754 | No | Later test purchase functionality excluded. |
| #756 | No | Later storefront documentation remains excluded. |
| #734 | No | Later cross border functionality excluded. |
| #758 | No | Later visual capture tooling only. |
| #653 | No | Unrelated deployment workflow remains excluded. |
| #753 | No | Later passkey management functionality excluded. |
| #752 | No | New host isolation remains excluded. |
| #654 | No | Unrelated backup image changes excluded. |
| #682 | Yes — scoped | Repairs existing payment outcome decisions. |
| #762 | No | Unrelated backup image changes excluded. |
| #761 | No | New cross-surface navigation remains excluded. |
| #763 | No | Later analytics proposal remains excluded. |
| #760 | No | Later surface management functionality excluded. |
| #759 | No | Later visual capture tooling only. |
| #765 | No | Optional language tooling beyond composition. |
| #757 | No | Later storefront functionality remains excluded. |
| #764 | No | Later Studio recovery functionality excluded. |
| #710 | Yes — scoped | Preserves existing mailbox proof recovery. |
| #768 | No | Later visual capture tooling only. |
| #767 | No | Later visual capture tooling only. |
| #766 | No | Later storefront functionality remains excluded. |
| #769 | No | New cross-surface navigation remains excluded. |
| #733 | No | Later staging infrastructure remains excluded. |
| #775 | No | Later storefront functionality remains excluded. |
| #770 | No | Later storefront functionality remains excluded. |
| #778 | Yes — scoped | Scopes existing transactional lock decisions. |
| #780 | Yes — scoped | Prevents duplicate recorded domain removals. |
| #781 | Yes — scoped | Makes existing lock tests deterministic. |
| #771 | No | Later storefront functionality remains excluded. |
| #789 | Yes — scoped | Makes existing job claims conditional. |
| #782 | Yes — scoped | Makes existing lock tests deterministic. |
| #790 | No | Later visual capture tooling only. |
| #794 | Yes — scoped | Makes existing job claims conditional. |
| #793 | Yes — scoped | Validates existing request boundary values. |
| #779 | Yes — scoped | Scopes existing transactional lock decisions. |
| #776 | No | Later storefront functionality remains excluded. |
| #783 | Yes — scoped | Scopes existing transactional lock decisions. |
| #797 | No | Later visual capture tooling only. |
| #785 | Yes — scoped | Limits existing lesson placement scans. |
| #795 | Yes — scoped | Validates existing request boundary values. |
| #792 | Yes — scoped | Validates existing request boundary values. |
| #786 | Yes — scoped | Serializes existing notification state decisions. |
| #773 | No | Later storefront functionality remains excluded. |
| #799 | No | Unrelated workflow tooling remains excluded. |
| #802 | No | Later visual capture tooling only. |
| #801 | No | Future migration files remain excluded. |
| #787 | Yes — retained | Existing campaign state guards retained. |
| #806 | Yes — scoped | Allows existing public preview assets. |
| #800 | Yes — retained | Existing response compatibility guards retained. |
| #784 | Yes — scoped | Validates existing request boundary values. |
| #804 | No | Unrelated workflow tooling remains excluded. |
| #803 | Yes — scoped | Validates existing request boundary values. |
| #807 | No | Later visual capture tooling only. |
| #798 | No | Later visual capture tooling only. |
| #808 | Yes — scoped | Preserves existing marketing state decisions. |
| #791 | Yes — scoped | Preserves existing KSeF state decisions. |
| #809 | Yes — scoped | Preserves existing catalogue write decisions. |
| #810 | Yes — scoped | Preserves existing marketing state decisions. |
| #772 | No | Later storefront functionality remains excluded. |
| #796 | Yes — scoped | Preserves existing KSeF state decisions. |
| #805 | Yes — scoped | Scopes existing transactional lock decisions. |
| #788 | Yes — scoped | Validates existing request boundary values. |
| #814 | Yes — scoped | Scopes existing transactional lock decisions. |
| #817 | No | Required workflow edit is prohibited. |
| #774 | No | Later storefront documentation remains excluded. |
| #777 | No | Later storefront functionality remains excluded. |
| #815 | Yes — scoped | Repairs existing carrier webhook rotation. |
| #816 | Yes — scoped | Preserves existing catalogue write decisions. |
| #813 | Yes — scoped | Validates existing import decisions atomically. |
| #820 | No | Later storefront documentation remains excluded. |
| #812 | Yes — scoped | Validates existing request boundary values. |
| #811 | Yes — scoped | Preserves existing subscription settlement decisions. |
| #821 | No | Additional coverage without runtime changes. |
| #818 | No | Optional typecheck tooling beyond composition. |
| #823 | No | Optional cleanup without behavior changes. |
| #825 | Yes — scoped | Serializes existing notification state decisions. |
| #822 | No | Later storefront rehearsal remains excluded. |
| #819 | Yes — scoped | Preserves existing catalogue write decisions. |
| #830 | No | Optional cleanup without behavior changes. |
| #824 | Yes — scoped | Preserves existing marketing state decisions. |
| #829 | Yes — retained | Existing release controls already documented. |
| #828 | No | Optional tooling without runtime repairs. |
| #834 | Yes — scoped | Returns consistent existing infrastructure failures. |
| #833 | Yes — retained | Existing release controls already documented. |
| #831 | Yes — scoped | Validates existing import decisions atomically. |
| #838 | No | Additional coverage without runtime changes. |
| #839 | No | Additional coverage without runtime changes. |
| #840 | No | Later visual capture tooling only. |
| #837 | No | Additional coverage without runtime changes. |
| #832 | Yes — scoped | Validates existing import decisions atomically. |
| #842 | No | Additional coverage without runtime changes. |
| #836 | Yes — scoped | Preserves existing catalogue write decisions. |
| #844 | No | Additional coverage without runtime changes. |
| #835 | Yes — scoped | Preserves existing marketing state decisions. |
| #846 | No | Additional coverage without runtime changes. |
| #845 | Yes — scoped | Preserves existing catalogue write decisions. |
| #848 | No | Later member transfer functionality excluded. |
| #847 | No | Additional coverage without runtime changes. |
| #851 | No | Later Studio recovery functionality excluded. |
| #852 | No | Additional coverage without runtime changes. |
| #855 | No | Later member transfer functionality excluded. |
| #843 | Yes — scoped | Validates existing import decisions atomically. |
| #841 | Yes — scoped | Returns consistent existing infrastructure failures. |
| #854 | Yes — scoped | Parses existing scope checker statements. |
| #858 | No | Later cross border functionality excluded. |
| #860 | No | Additional coverage without runtime changes. |
| #859 | No | Additional coverage without runtime changes. |
| #853 | No | Additional coverage without runtime changes. |
| #857 | No | Additional coverage without runtime changes. |
| #864 | No | Future migration files remain excluded. |
| #826 | Yes — scoped | Scopes existing transactional lock decisions. |
| #869 | No | Independent layout improvement remains deferred. |
| #876 | No | Additional coverage without runtime changes. |
| #871 | Yes — retained | Existing invoice correctness guards retained. |
| #849 | Yes — scoped | Requires existing coupon locking row. |
| #868 | Yes — retained | Existing release controls already documented. |
| #861 | No | Later release planning remains excluded. |
| #856 | Yes — retained | Existing checkout race guards retained. |
| #866 | Yes — retained | Existing carrier mail guards retained. |
| #879 | No | Later storefront browser routing excluded. |
| #862 | No | Later cross border functionality excluded. |
| #867 | No | New host isolation remains excluded. |
| #874 | No | Pending workflow coupling prevents backport. |
| #827 | Yes — scoped | Preserves existing catalogue write decisions. |
| #881 | Yes — scoped | Preserves existing subscription settlement decisions. |
| #882 | Yes — retained | Existing invoice correctness guards retained. |
| #870 | No | Later cross border functionality excluded. |
| #891 | Yes — scoped | Repairs existing payment outcome decisions. |
| #893 | No | Later cross border functionality excluded. |
| #895 | Yes — scoped | Preserves existing concurrent settings changes. |
| #896 | Yes — scoped | Preserves existing concurrent settings changes. |
| #898 | Yes — retained | Existing response compatibility guards retained. |
| #904 | Yes — retained | Existing checkout race guards retained. |
| #897 | Yes — scoped | Preserves existing concurrent settings changes. |
| #909 | Yes — retained | Existing inline scope guards retained. |
| #908 | Yes — retained | Existing response compatibility guards retained. |
| #913 | No | Optional diagnostics without runtime repairs. |
| #911 | Yes — scoped | Requires configured PostgreSQL during tests. |
| #914 | Yes — retained | Existing inline scope guards retained. |
| #916 | Yes — retained | Existing checkout race guards retained. |
| #917 | Yes — scoped | Repairs existing dormant provider boundaries. |
| #918 | Yes — retained | Existing campaign state guards retained. |
| #921 | Yes — scoped | Refuses older existing quota snapshots. |
| #923 | Yes — scoped | Supports every declared browser target. |
| #924 | Yes — scoped | Repairs existing payment outcome decisions. |
| #927 | Yes — scoped | Bounds existing inline payment loading. |

## Scoped decisions

- #710 supplies magic-link consumption recovery only. Its free-checkout queue and migration 0216 remain excluded.
- #779 supplies explicit isolation, compared quota-only updates and credential-write serialization for existing delivery/carrier transactions. Its campaign run-number column and migration 0217 remain excluded.
- #815 supplies the existing carrier-webhook rotation repair; later cross-border reporting remains excluded.
- #895–#897 protect existing partial settings and stale whole-value saves; later storefront-mode and cross-border settings remain excluded.
- #917 supplies dormant-provider boundaries, current-host validation and regressions. The later route-host-class system is not imported.
- #923 supplies supported-browser replacements, lint and emitted-bundle coverage for the existing SPA and inline scripts, not later storefront scripts.
- #927 supplies the existing inline loader deadline and applicable regressions; it does not authorize inline production payments.

## Workflow boundary

No `.github/workflows/*` file is changed by these backports. #817 changes CI memory
settings in that prohibited area; the local compiler uses an 8 GiB heap instead.
#874 couples its staging smoke/evidence change to a workflow edit. It is not
partially applied: release 3 retains its inherited staging smoke interface.
Those workflow changes require a separate authorized change, not a push from this task.

## Composition verification adaptations

- Preserve finished release 2's `pubcourse-v2` validator and its deliberately older
  stored-body fixture; new cache-boundary regressions use the current validator.
- Force repeatable-read isolation only in the serialization-error injection test.
  The actual repaired writes remain explicitly read committed, where a concurrent
  row update normally waits and continues instead of generating SQLSTATE 40001.
- Compare the expected grant with the row locked by `setGrantWindow` before an
  adoption updates its dates; a concurrent lifetime grant must remain intact.
- Wait for the course-switch discard dialog to leave the document before querying
  the replacement editor's accessible controls. No production transition changes.
- Local gates use the worker's existing Python 3.13, a canonical temporary directory
  and an independently migrated disposable base database. The legacy development
  email test reads that base directly rather than creating its own schema.
  These are local harness prerequisites, not deployment configuration changes.

## Verification boundary

The [0210 release record](release-composition-0210.md) contains PostgreSQL 17
measurements, the timeout/stop plan and rolling/application rollback conditions.
This inventory is not provider-enablement approval, production execution evidence
or an independent review.
