#pragma once

namespace metalvr {
class Driver;

// Serves the browser bridge over a socket inherited from the MacRift app.
void runMacRiftWeb(int fd, Driver &driver);
} // namespace metalvr
