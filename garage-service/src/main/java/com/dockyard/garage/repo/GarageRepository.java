package com.dockyard.garage.repo;

import com.dockyard.garage.model.Garage;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface GarageRepository extends JpaRepository<Garage, Long> {
    List<Garage> findByOwnerUsernameOrderByUpdatedAtDesc(String ownerUsername);
    Optional<Garage> findByIdAndOwnerUsername(Long id, String ownerUsername);
}
