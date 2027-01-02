# Changelog

## [0.5.0](https://github.com/FerdiHS/devradar/compare/0.4.0...0.5.0) (2027-01-02)


### Features

* **settings:** add opt-in automated synchronization preferences ([#191](https://github.com/FerdiHS/devradar/issues/191)) ([06474c3](https://github.com/FerdiHS/devradar/commit/06474c323a2c581b37e43908a85d7314cb31031e))
* **sync:** add periodic synchronization ([#198](https://github.com/FerdiHS/devradar/issues/198)) ([9ccc5d3](https://github.com/FerdiHS/devradar/commit/9ccc5d344a9f6f8c91d277aa425d44806ec7fe52))
* **sync:** add startup synchronization ([#195](https://github.com/FerdiHS/devradar/issues/195)) ([df46dc9](https://github.com/FerdiHS/devradar/commit/df46dc92c268a7b8f3ee749e073b8bc5ca4f834d))


### Bug Fixes

* **sync:** preserve automatic sync status and notices ([#194](https://github.com/FerdiHS/devradar/issues/194)) ([cdaab76](https://github.com/FerdiHS/devradar/commit/cdaab762fd7c8b6957fa51e70ee28adc19fce2d9))

## [0.4.0](https://github.com/FerdiHS/devradar/compare/0.3.0...0.4.0) (2026-12-25)


### Features

* **activity:** record reviews and comments ([#153](https://github.com/FerdiHS/devradar/issues/153)) ([a1bb973](https://github.com/FerdiHS/devradar/commit/a1bb97363695d6e155de3ce629360d5da7e462d3))
* **follow:** safely change a followed person's note destination ([#149](https://github.com/FerdiHS/devradar/issues/149)) ([75ce466](https://github.com/FerdiHS/devradar/commit/75ce46616259919390074767a79c0432aaa81dac))
* manage followed people ([#146](https://github.com/FerdiHS/devradar/issues/146)) ([1dd85fb](https://github.com/FerdiHS/devradar/commit/1dd85fb324db35a3cd57683f53f6d7117f05e393))

## [0.3.0](https://github.com/FerdiHS/devradar/compare/0.2.0...0.3.0) (2026-09-26)


### Features

* add declarative settings with legacy fallback ([#135](https://github.com/FerdiHS/devradar/issues/135)) ([96617b6](https://github.com/FerdiHS/devradar/commit/96617b6307110b597571e0ec7ed9b3c1068c41ce))
* **settings:** add global activity-family filters ([#123](https://github.com/FerdiHS/devradar/issues/123)) ([71de4bb](https://github.com/FerdiHS/devradar/commit/71de4bb7ce0b0366e23c02e64ee01e35f2aae957))
* **sync:** add sequential Sync All and aggregate result feedback ([#126](https://github.com/FerdiHS/devradar/issues/126)) ([ef424b3](https://github.com/FerdiHS/devradar/commit/ef424b3cd6cb9f7ec7b2464667392b14bdc42d80))


### Bug Fixes

* **sync:** report provider-wide stops accurately ([#134](https://github.com/FerdiHS/devradar/issues/134)) ([96a1e3f](https://github.com/FerdiHS/devradar/commit/96a1e3f4beb7edbb796b20fa92e2f639f7ace1ea))

## [0.2.0](https://github.com/FerdiHS/devradar/compare/0.1.0...0.2.0) (2026-09-15)


### Features

* **activity:** implement v0.2 activity domain ([#75](https://github.com/FerdiHS/devradar/issues/75)) ([1256b8a](https://github.com/FerdiHS/devradar/commit/1256b8a8be4ac8bf79baf5597475755f0bace5ca))
* **follow:** add followed-person setup workflow ([#101](https://github.com/FerdiHS/devradar/issues/101)) ([dc12001](https://github.com/FerdiHS/devradar/commit/dc12001d39a1a2de83ea725871a89687c14192b7))
* **github:** add public activity provider adapter ([#81](https://github.com/FerdiHS/devradar/issues/81)) ([f63a07b](https://github.com/FerdiHS/devradar/commit/f63a07b83c5a62b0398a819efe3f3bfa990e25dd))
* **notes:** add current-content-safe persistence adapter ([#93](https://github.com/FerdiHS/devradar/issues/93)) ([13097a0](https://github.com/FerdiHS/devradar/commit/13097a018414858d669c7b5ee82b63b73f915654))
* **notes:** complete person-note association ([#107](https://github.com/FerdiHS/devradar/issues/107)) ([278d0fb](https://github.com/FerdiHS/devradar/commit/278d0fb5a59f3e4993806e92c957906fa8cf651b))
* **notes:** implement managed-section parsing and canonical rendering ([#77](https://github.com/FerdiHS/devradar/issues/77)) ([1dded0b](https://github.com/FerdiHS/devradar/commit/1dded0ba09cdbfc3b45c3735a27fbc898d0ffe51))
* **settings:** allow date-only tracking starts ([#112](https://github.com/FerdiHS/devradar/issues/112)) ([d912724](https://github.com/FerdiHS/devradar/commit/d912724c8b4012b8297ad1d2b2ad14e5651f6923))
* **settings:** implement schema-v1 validation ([#78](https://github.com/FerdiHS/devradar/issues/78)) ([a6c11d4](https://github.com/FerdiHS/devradar/commit/a6c11d4a9acd4ee3419965e3359d394383cc1afc))
* **settings:** integrate validated plugin-data persistence ([#90](https://github.com/FerdiHS/devradar/issues/90)) ([fba23de](https://github.com/FerdiHS/devradar/commit/fba23de6a3416ca19fdabf62e2a7613f86295a5c))
* **sync:** implement canonical reconciliation and state transitions ([#89](https://github.com/FerdiHS/devradar/issues/89)) ([74a9827](https://github.com/FerdiHS/devradar/commit/74a982778c5f73a03bda9ff67662c502003bd060))
* **sync:** implement Sync One orchestration ([#102](https://github.com/FerdiHS/devradar/issues/102)) ([a001ed8](https://github.com/FerdiHS/devradar/commit/a001ed8a23e1844ddbbde66736ce0ecdd5099369))


### Bug Fixes

* **activity:** align timestamp profile diagnostics and regression tests ([#80](https://github.com/FerdiHS/devradar/issues/80)) ([96a4292](https://github.com/FerdiHS/devradar/commit/96a4292bd79aedbb1dd50b1fb117dac1ccb83e40))

## 0.1.0 (2026-08-05)


### Bug Fixes

* **release:** align Release Please marker detection ([#24](https://github.com/FerdiHS/devradar/issues/24)) ([c7c1393](https://github.com/FerdiHS/devradar/commit/c7c1393286f15513d25f776c46d9d4c70c9be746))


### Documentation

* document initial Release Please bootstrap ([#21](https://github.com/FerdiHS/devradar/issues/21)) ([8dedde0](https://github.com/FerdiHS/devradar/commit/8dedde0a645a83a3814c1295322b09d44561c715))
