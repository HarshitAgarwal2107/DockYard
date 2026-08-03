package com.dockyard.garage.repo;

import com.dockyard.garage.model.SecurityAccount;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface SecurityAccountRepository extends JpaRepository<SecurityAccount, Long> {
    Optional<SecurityAccount> findByGarageId(String garageId);
    void deleteByGarageId(String garageId);
}
