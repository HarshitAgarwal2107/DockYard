package com.dockyard.garage.repo;

import com.dockyard.garage.model.Blueprint;
import org.springframework.data.jpa.repository.JpaRepository;

public interface BlueprintRepository extends JpaRepository<Blueprint, String> {
}
