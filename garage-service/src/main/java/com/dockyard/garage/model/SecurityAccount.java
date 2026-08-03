package com.dockyard.garage.model;

import jakarta.persistence.*;

/**
 * The security-guard login for ONE garage (one account per garage, replaced
 * on re-setup). Password stored as a bcrypt hash, same approach as
 * auth-service's users.
 */
@Entity
@Table(name = "security_account", uniqueConstraints = @UniqueConstraint(columnNames = "garageId"))
public class SecurityAccount {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private String garageId;

    @Column(nullable = false)
    private String username;

    @Column(nullable = false)
    private String passwordHash;

    protected SecurityAccount() { }

    public SecurityAccount(String garageId, String username, String passwordHash) {
        this.garageId = garageId;
        this.username = username;
        this.passwordHash = passwordHash;
    }

    public Long getId() { return id; }
    public String getGarageId() { return garageId; }
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    public String getPasswordHash() { return passwordHash; }
    public void setPasswordHash(String passwordHash) { this.passwordHash = passwordHash; }
}
