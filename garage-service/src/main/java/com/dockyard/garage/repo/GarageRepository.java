package com.dockyard.garage.repo;

import com.dockyard.garage.model.Garage;
import org.springframework.data.jpa.repository.JpaRepository;

public interface GarageRepository extends JpaRepository<Garage, String> {
}
