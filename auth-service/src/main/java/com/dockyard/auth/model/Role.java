package com.dockyard.auth.model;

public enum Role {
    MASTER,     // master admin - provisions owner accounts
    OWNER,      // garage owner / admin
    SECURITY,   // monitoring staff
    DRIVER      // guest tokens only (no stored account)
}
