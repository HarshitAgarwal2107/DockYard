package com.dockyard.auth.model;

public enum Role {
    OWNER,      // garage owner / admin
    SECURITY,   // monitoring staff
    DRIVER      // guest tokens only (no stored account)
}
