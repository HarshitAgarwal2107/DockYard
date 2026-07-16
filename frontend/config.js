// Dockyard frontend config - the single place URLs live.
// gateway:        base URL every API call goes through
// frontendOrigin: origin baked into QR codes (the driver's phone must be able
//                 to reach this - swap for your LAN IP / domain when demoing)
window.DOCKYARD = {
  gateway: "http://localhost:8080",
  frontendOrigin: window.location.origin
};
