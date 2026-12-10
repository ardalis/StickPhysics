# Architecture Decision Records

These records capture the major technology and design choices for StickPhysics. Each one is
append-only: a decision that changes gets a new ADR that supersedes the old one. Written with the
`architecture:adr-writing` skill; files are `adr-NNN-short-slug.md`.

- [ADR 001 - Jolt Physics With Segmented Spring-Hinge Sticks](adr-001-jolt-segmented-stick-bending.md)
- [ADR 002 - Per-Stick Segment Count and Bend Inertia From a Joint-Frequency Limit](adr-002-per-stick-segment-tuning.md)
- [ADR 003 - Stick Value Limits and a Stiffness Ceiling for Custom Sticks](adr-003-stick-value-limits.md)
- [ADR 004 - Twisting Joints for Woven Sticks, Read Friction From Jolt's Contact Cache](adr-004-twisting-joints-for-woven-sticks.md)
- [ADR 005 - Hinges Stay the Default Joint, Twisting Joints Only for Woven and Bent Sticks](adr-005-hinges-stay-the-default-joint.md)
- [ADR 006 - Physics Runs in a Web Worker Behind a Batched Command Protocol](adr-006-physics-in-a-web-worker.md)
- [ADR 007 - Freeze Settled Scenes, Settle Out of Sight, and Ship Settled Woven Bombs](adr-007-freeze-settled-scenes.md)
- [ADR 008 - Jolt Sleeping Stays Off While the Skipped-Rotation Pass Keeps Every Body Awake](adr-008-jolt-sleeping-stays-off.md)
