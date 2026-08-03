// Dockyard frontend config - the single place URLs live.
// gateway:        base URL every API call goes through
// frontendOrigin: origin baked into QR codes (the driver's phone must be able
//                 to reach this - swap for your LAN IP / domain when demoing)
window.DOCKYARD = {
  gateway: "http://localhost:8080",
  frontendOrigin: window.location.origin,
  // where driver-service serves the driver app (QR codes point here)
  driverApp: "http://localhost:8083",
  // where security-service serves the security console
  securityApp: "http://localhost:8084",
  // where master-admin-service serves the owner-provisioning console
  masterAdminApp: "http://localhost:8085"
};
